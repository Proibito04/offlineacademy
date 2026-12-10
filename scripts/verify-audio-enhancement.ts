import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, truncate, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { NextRequest } from 'next/server'
import { AUDIO_PRESET_VERSION, audioEnhancementFilters, enhanceVideoAudio, probeEnhancedAudioMedia } from '../lib/audio-enhancement'
import { runMediaProcess } from '../lib/media-process'

// Always use an isolated database, course library, and generated-video directory.
async function main() {
  const temporary = await mkdtemp(join(tmpdir(), 'offlineacademy-enhanced-audio-'))
  const root = join(temporary, 'courses with spaces')
  const folder = join(root, 'Fixture Course')
  const storage = join(temporary, 'generated media')
  await mkdir(folder, { recursive: true })
  process.env.DATABASE_URL = `file:${join(temporary, 'test.db')}`
  process.env.COURSES_ROOT = root
  process.env.ENHANCED_AUDIO_DIR = storage
  process.env.TRANSCRIPTION_ENABLED = 'false'
  const push = spawnSync(process.execPath, [resolve('node_modules/prisma/build/index.js'), 'db', 'push', '--skip-generate'], { env: process.env, encoding: 'utf8' })
  assert.equal(push.status, 0, push.stdout + push.stderr)
  const { prisma } = await import('../lib/prisma')
  const store = await import('../lib/audio-enhancement-store')
  const { GET, POST } = await import('../app/api/lesson/[lessonId]/enhanced-audio/route')
  const { GET: fileGET, HEAD: fileHEAD } = await import('../app/api/lesson/[lessonId]/enhanced-audio/file/route')
  const { saveImportedLesson } = await import('../lib/lesson-import')
  const request = (url: string, method = 'GET', range?: string) => new NextRequest(new URL(url, 'http://localhost'), { method, headers: range ? { Range: range } : {} })
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg'
  const generate = async (name: string, channels: number, offset = 0, withAudio = true) => {
    const path = join(folder, name)
    await runMediaProcess(ffmpeg, ['-nostdin', '-n', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=25:d=5',
      ...(withAudio ? ['-itsoffset', String(offset), '-f', 'lavfi', '-i', "aevalsrc='if(between(t,1,2),0.15*sin(2*PI*700*t),0)':s=48000:d=4", '-map', '0:v', '-map', '1:a', '-ac', String(channels), '-c:a', 'aac'] : []),
      '-c:v', 'libx264', '-threads', '1', path])
    return path
  }
  const hashStream = async (path: string, stream: string) => (await runMediaProcess(ffmpeg, [
    '-nostdin', '-v', 'error', '-i', path, '-map', stream, '-c', 'copy', '-f', 'hash', '-hash', 'sha256', '-',
  ])).stdout.trim()

  try {
    const stereo = await generate('stéréo lesson.mp4', 2)
    const mono = await generate('mono offset.mp4', 1, 0.6)
    const multi = await generate('surround.mp4', 6)
    const noAudio = await generate('no audio.mp4', 1, 0, false)
    const course = await prisma.course.create({ data: { name: 'Fixture Course', slug: 'fixture', path: folder,
      modules: { create: { name: 'Lessons', slug: 'lessons' } } } })
    const module = await prisma.module.findFirstOrThrow({ where: { courseId: course.id } })
    const addLesson = (path: string, slug: string) => prisma.lesson.create({ data: { moduleId: module.id, title: slug, slug,
      filePath: `Fixture Course/${path.split('/').pop()}`, fileName: path.split('/').pop()!, mimeType: 'video/mp4' } })
    const lesson = await addLesson(stereo, 'stereo')
    const context = { params: Promise.resolve({ lessonId: lesson.id }) }
    const url = `/api/lesson/${lesson.id}/enhanced-audio`
    assert.equal((await (await GET(request(url), context)).json()).status, 'not_generated')
    assert.equal((await GET(request(url), context)).headers.get('cache-control'), 'no-store')
    const expected = 'pan=mono|c0=0.5*c0+0.5*c1,aresample=32000,highpass=f=85,lowpass=f=7500,afftdn=nr=6:nf=-45:tn=1,equalizer=f=2500:t=q:w=1:g=2,dynaudnorm=f=500:g=31:p=0.85:m=3:r=0.12,volume=4dB,alimiter=limit=0.85:level=false:latency=true'
    assert.equal(audioEnhancementFilters(2), expected)
    assert.equal(audioEnhancementFilters(1), expected.slice(expected.indexOf('aresample')))
    assert.throws(() => audioEnhancementFilters(6), /6 canali/)

    const beforeHash = await hashStream(stereo, '0:v:0')
    await chmod(stereo, 0o444)
    await chmod(folder, 0o555)
    // The POST queues metadata only: no generated files, no FFmpeg, even for
    // concurrent requests. A disconnected browser does not own the job.
    const posts = await Promise.all(Array.from({ length: 6 }, () => POST(request(url, 'POST'), context)))
    assert.ok(posts.every(response => response.status === 202))
    assert.equal(await prisma.audioEnhancementJob.count(), 1)
    assert.equal((await store.getAudioEnhancementView(lesson.id)).status, 'queued')
    await assert.rejects(() => readdir(storage), { code: 'ENOENT' })
    let calls = 0
    await Promise.all([store.processNextAudioEnhancement({ enhance: async (...args) => { calls++; return enhanceVideoAudio(...args) } }), store.processNextAudioEnhancement({ enhance: async (...args) => { calls++; return enhanceVideoAudio(...args) } })])
    assert.equal(calls, 1, 'Concurrent workers must share one lease')
    let view = await store.getAudioEnhancementView(lesson.id)
    assert.equal(view.status, 'ready')
    assert.ok(view.video && view.originalAudioUrl)
    const job = await prisma.audioEnhancementJob.findUniqueOrThrow({ where: { lessonId: lesson.id } })
    assert.equal(job.presetVersion, AUDIO_PRESET_VERSION)
    assert.equal(job.originalAudioCodec, 'aac')
    assert.ok(job.outputFile && job.originalAudioFile)
    const generated = await store.enhancedAudioPath(job.outputFile)
    const original = await store.enhancedAudioPath(job.originalAudioFile)
    const probe = await probeEnhancedAudioMedia(generated)
    const audio = probe.streams.find(stream => stream.codec_type === 'audio')!
    assert.deepEqual([audio.codec_name, audio.channels, audio.sample_rate], ['aac', 1, '32000'])
    assert.equal(await hashStream(generated, '0:v:0'), beforeHash, 'Video packets must remain byte-identical')
    assert.equal(await hashStream(stereo, '0:v:0'), beforeHash, 'Original source must remain intact')
    assert.equal(await hashStream(original, '0:a:0'), await hashStream(stereo, '0:a:0'), 'Backup must retain the original compressed audio packets')
    await prisma.$disconnect()
    assert.deepEqual(await store.getAudioEnhancementView(lesson.id), view, 'Result survives a database reconnection/page reopen')
    const reused = await POST(request(url, 'POST'), context)
    assert.equal(reused.status, 200)
    assert.equal((await reused.json()).video.url, view.video!.url)
    assert.equal(await store.processNextAudioEnhancement(), false)

    const fileUrl = view.video!.url
    const bytes = await readFile(generated)
    const full = await fileGET(request(fileUrl), context)
    assert.equal(full.headers.get('content-type'), 'video/mp4')
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes)
    const download = await fileHEAD(request(fileUrl + '&download=1', 'HEAD'), context)
    assert.match(download.headers.get('content-disposition')!, /^attachment;/)
    for (const [range, start, end] of [['bytes=0-1', 0, 1], ['bytes=11-31', 11, 31], ['bytes=-19', bytes.length - 19, bytes.length - 1], [`bytes=${bytes.length - 4}-`, bytes.length - 4, bytes.length - 1]] as const) {
      const response = await fileGET(request(fileUrl, 'GET', range), context)
      assert.equal(response.status, 206)
      assert.equal(response.headers.get('content-range'), `bytes ${start}-${end}/${bytes.length}`)
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(start, end + 1))
    }
    for (const range of ['bytes=-0', 'bytes=0-1,5-7', 'bytes=5-2', 'bytes=-99999999999999999999', `bytes=${bytes.length}-`]) assert.equal((await fileGET(request(fileUrl, 'GET', range), context)).status, 416)
    const head = await fileHEAD(request(fileUrl, 'HEAD'), context)
    assert.equal(head.body, null)
    assert.equal(head.headers.get('content-length'), String(bytes.length))
    const backupResponse = await fileGET(request(view.originalAudioUrl!), context)
    assert.equal(backupResponse.headers.get('content-type'), 'audio/mp4')
    assert.match(backupResponse.headers.get('content-disposition')!, /^attachment;/)
    assert.deepEqual(Buffer.from(await backupResponse.arrayBuffer()), await readFile(original))
    assert.equal((await fileGET(request(fileUrl.replace(/v=[^&]+/, 'v=old')), context)).status, 404)
    const controller = new AbortController()
    const stream = await fileGET(new NextRequest(new URL(fileUrl, 'http://localhost'), { signal: controller.signal }), context)
    const reader = stream.body!.getReader()
    await reader.read(); controller.abort()
    await reader.cancel().catch(() => {})
    await prisma.course.update({ where: { id: course.id }, data: { hidden: true } })
    assert.equal((await GET(request(url), context)).status, 404)
    assert.equal((await POST(request(url, 'POST'), context)).status, 404)
    assert.equal((await fileGET(request(fileUrl), context)).status, 404)
    assert.equal((await fileGET(request(view.originalAudioUrl!), context)).status, 404)
    await prisma.course.update({ where: { id: course.id }, data: { hidden: false } })
    assert.equal((await GET(request(url), { params: Promise.resolve({ lessonId: 'missing' }) })).status, 404)

    // Explicit unsupported-channel/no-audio errors remain retryable in the UI.
    for (const [path, slug, message] of [[multi, 'multi', /6 canali/], [noAudio, 'silent-video', /non contiene una traccia audio/]] as const) {
      const failed = await addLesson(path, slug)
      await store.queueAudioEnhancement(failed.id)
      await store.processNextAudioEnhancement()
      const failedView = await store.getAudioEnhancementView(failed.id)
      assert.equal(failedView.status, 'failed'); assert.match(failedView.error!, message)
      await store.queueAudioEnhancement(failed.id)
      assert.equal((await store.getAudioEnhancementView(failed.id)).status, 'queued')
      await prisma.audioEnhancementJob.delete({ where: { lessonId: failed.id } })
    }

    const monoLesson = await addLesson(mono, 'mono')
    await store.queueAudioEnhancement(monoLesson.id)
    await store.processNextAudioEnhancement()
    assert.equal((await store.getAudioEnhancementView(monoLesson.id)).status, 'ready')
    const monoJob = await prisma.audioEnhancementJob.findUniqueOrThrow({ where: { lessonId: monoLesson.id } })
    assert.ok(monoJob.audioOffset! > 0.5)
    const monoOutput = await store.enhancedAudioPath(monoJob.outputFile!)
    // Compare the actual decoded signal on the video timeline, including AAC
    // priming and a positive stream offset. The beep onset must stay within 20ms.
    const onset = async (path: string) => {
      // runMediaProcess bounds text diagnostics, so use a file for binary PCM.
      const file = join(temporary, `pcm-${path === mono ? 'source' : 'output'}.wav`)
      await runMediaProcess(ffmpeg, ['-nostdin', '-n', '-v', 'error', '-i', path, '-map', '0:a:0', '-af', 'aresample=32000:first_pts=0', '-ac', '1', '-c:a', 'pcm_s16le', '-f', 's16le', file])
      const buffer = await readFile(file)
      for (let sample = 0; sample < buffer.length / 2 - 320; sample += 320) {
        let power = 0
        for (let index = 0; index < 320; index++) power += buffer.readInt16LE((sample + index) * 2) ** 2
        if (Math.sqrt(power / 320) > 200) return sample / 32000
      }
      throw new Error('Beep missing')
    }
    assert.ok(Math.abs(await onset(mono) - await onset(monoOutput)) <= 0.02, 'Embedded AAC must preserve audible alignment')

    // Non-AAC originals retain their native packets in MKA; MKV video is copied.
    await chmod(folder, 0o755)
    const pcmSource = join(folder, 'original PCM.mkv')
    await runMediaProcess(ffmpeg, ['-nostdin', '-n', '-v', 'error', '-i', mono, '-c:v', 'copy', '-c:a', 'pcm_s16le', pcmSource])
    await chmod(folder, 0o555)
    const pcmLesson = await addLesson(pcmSource, 'pcm')
    await store.queueAudioEnhancement(pcmLesson.id)
    await store.processNextAudioEnhancement()
    assert.equal((await store.getAudioEnhancementView(pcmLesson.id)).status, 'ready')
    const pcmJob = await prisma.audioEnhancementJob.findUniqueOrThrow({ where: { lessonId: pcmLesson.id } })
    assert.ok(pcmJob.outputFile!.endsWith('.mkv') && pcmJob.originalAudioFile!.endsWith('.mka'))
    assert.equal(await hashStream(await store.enhancedAudioPath(pcmJob.originalAudioFile!), '0:a:0'), await hashStream(pcmSource, '0:a:0'))

    // Missing binaries, corrupt output, and output replacement are safe failures.
    await truncate(generated, 128)
    assert.equal((await store.getAudioEnhancementView(lesson.id)).status, 'failed')
    await store.queueAudioEnhancement(lesson.id)
    const previousFFmpeg = process.env.FFMPEG_PATH
    process.env.FFMPEG_PATH = join(temporary, 'missing ffmpeg')
    await store.processNextAudioEnhancement()
    assert.match((await store.getAudioEnhancementView(lesson.id)).error!, /non è installato/)
    process.env.FFMPEG_PATH = previousFFmpeg || ffmpeg
    await store.queueAudioEnhancement(lesson.id)
    const claim = await store.claimAudioEnhancementJob()
    assert.ok(claim)
    await prisma.audioEnhancementJob.update({ where: { lessonId: lesson.id }, data: { leaseExpiresAt: new Date(0) } })
    const recovered = await store.claimAudioEnhancementJob()
    assert.ok(recovered && recovered.leaseToken !== claim.leaseToken)
    await prisma.audioEnhancementJob.update({ where: { lessonId: lesson.id }, data: { leaseExpiresAt: new Date(0), attempts: 3 } })
    assert.equal(await store.claimAudioEnhancementJob(), null)
    assert.equal((await store.getAudioEnhancementView(lesson.id)).status, 'failed')
    await store.queueAudioEnhancement(lesson.id)
    await store.processNextAudioEnhancement()
    assert.equal((await store.getAudioEnhancementView(lesson.id)).status, 'ready')

    await prisma.audioEnhancementJob.update({ where: { lessonId: lesson.id }, data: { status: 'failed' } })
    await store.queueAudioEnhancement(lesson.id)
    const interruption = new AbortController()
    await store.processNextAudioEnhancement({ signal: interruption.signal, enhance: async (input, _directory, signal) => {
      const timer = setTimeout(() => interruption.abort(new Error('Test shutdown')), 150)
      try { await runMediaProcess(ffmpeg, ['-nostdin', '-v', 'error', '-re', '-i', input, '-map', '0:a:0', '-f', 'null', '-'], signal) }
      finally { clearTimeout(timer) }
      throw new Error('Expected shutdown')
    } })
    assert.equal((await store.getAudioEnhancementView(lesson.id)).status, 'queued')
    assert.equal((await prisma.audioEnhancementJob.findUniqueOrThrow({ where: { lessonId: lesson.id } })).attempts, 0)
    const beforeLate = await prisma.audioEnhancementJob.findUniqueOrThrow({ where: { lessonId: lesson.id } })
    await store.processNextAudioEnhancement({ enhance: async (...args) => {
      const result = await enhanceVideoAudio(...args)
      await prisma.audioEnhancementJob.update({ where: { lessonId: lesson.id }, data: { leaseToken: 'new-worker', leaseExpiresAt: new Date(Date.now() + 300000) } })
      return result
    } })
    const afterLate = await prisma.audioEnhancementJob.findUniqueOrThrow({ where: { lessonId: lesson.id } })
    assert.equal(afterLate.status, 'processing')
    assert.equal(afterLate.leaseToken, 'new-worker')
    assert.equal(afterLate.outputFile, beforeLate.outputFile, 'A late worker must not replace the committed artifact')
    await prisma.audioEnhancementJob.update({ where: { lessonId: lesson.id }, data: { status: 'failed', leaseToken: null, leaseExpiresAt: null } })
    await store.queueAudioEnhancement(lesson.id)
    await store.processNextAudioEnhancement()

    // A preset change invalidates the old result without ever exposing its file.
    await prisma.audioEnhancementJob.update({ where: { lessonId: lesson.id }, data: { presetVersion: 'old-preset' } })
    assert.equal((await store.getAudioEnhancementView(lesson.id)).stale, true)
    assert.equal((await fileGET(request(fileUrl), context)).status, 404)
    await store.queueAudioEnhancement(lesson.id)
    await store.processNextAudioEnhancement()
    const sourceStats = await stat(stereo)
    await utimes(stereo, sourceStats.atime, new Date(sourceStats.mtimeMs + 2000))
    assert.equal((await store.getAudioEnhancementView(lesson.id)).stale, true)

    // A scanner reconciliation retains the finished artifact and fences leases.
    const retained = await prisma.lesson.create({ data: { moduleId: module.id, title: 'Retained', slug: 'old-mono', filePath: monoLesson.filePath,
      fileName: monoLesson.fileName, mimeType: monoLesson.mimeType, createdAt: new Date(0) } })
    const reconciled = await saveImportedLesson(course.id, { moduleId: module.id, title: 'Merged', slug: monoLesson.slug, filePath: monoLesson.filePath,
      fileName: monoLesson.fileName, mimeType: monoLesson.mimeType })
    assert.equal(reconciled.lesson.id, retained.id)
    assert.equal((await store.getAudioEnhancementView(retained.id)).status, 'ready')
    assert.equal(await prisma.lesson.findUnique({ where: { id: monoLesson.id } }), null)

    const names = await readdir(storage)
    assert.ok(names.every(name => !name.startsWith('.work-')), 'Temporary files must be cleaned after success/failure')
    const fakeDirectory = join(storage, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')
    await mkdir(fakeDirectory)
    await symlink(stereo, join(fakeDirectory, 'video.mp4'))
    await assert.rejects(() => store.enhancedAudioPath('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/video.mp4'), /non disponibile/)
    await prisma.course.delete({ where: { id: course.id } })
    assert.equal(await prisma.audioEnhancementJob.count(), 0)
    for (const name of await readdir(storage)) await utimes(join(storage, name), new Date(0), new Date(0))
    await store.cleanupEnhancedAudioFiles()
    assert.deepEqual(await readdir(storage), [], 'Deleted lessons and abandoned artifacts are collected')
    console.log('Audio enhancement passed: exact preset, AAC/mono/32kHz, video/audio packet preservation, offsets/codec delay, durable queue, duplicate requests/workers, reconnection, ranges/HEAD/cancellation, access control, errors/retry, leases, stale source/preset, read-only inputs, scanner reconciliation and cleanup.')
  } finally {
    await chmod(folder, 0o755).catch(() => {})
    await prisma.$disconnect()
    await rm(temporary, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
