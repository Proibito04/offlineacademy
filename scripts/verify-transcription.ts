import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Always create our own database. Running this command can never alter the live library.
async function main() {
  const temporary = await mkdtemp(join(tmpdir(), 'offlineacademy-transcription-verify-'))
  const root = join(temporary, 'courses')
  const folder = join(root, 'Fixture Course')
  await mkdir(folder, { recursive: true })
  process.env.DATABASE_URL = `file:${join(temporary, 'test.db')}`
  process.env.COURSES_ROOT = root
  process.env.WHISPER_URL = 'http://127.0.0.1:1/inference'
  process.env.WHISPER_MODEL = 'ggml-base.bin'
  process.env.TRANSCRIPTION_ENABLED = 'false'
  process.env.TRANSCRIPTION_BACKFILL_EXISTING = 'false'
  await writeFile(join(temporary, 'test.db'), '')
  const push = spawnSync(process.execPath, [resolve('node_modules/prisma/build/index.js'), 'db', 'push', '--skip-generate'], {
    env: process.env, encoding: 'utf8',
  })
  assert.equal(push.status, 0, push.stdout + push.stderr)
  const { prisma } = await import('../lib/prisma')
  const store = await import('../lib/transcript-store')
  const { hashMedia, mediaFingerprint } = await import('../lib/transcription')
  const { scanCoursesDirectory } = await import('../lib/scanner')
  const { saveImportedLesson } = await import('../lib/lesson-import')
  const { GET: transcriptGET } = await import('../app/api/lesson/[lessonId]/transcript/route')
  const { GET: captionsGET } = await import('../app/api/lesson/[lessonId]/transcript/subtitles.vtt/route')
  const { POST: retryPOST } = await import('../app/api/lesson/[lessonId]/transcript/retry/route')
  const { formatTimestampedTranscript } = await import('../lib/transcript-format')
  type Result = import('../lib/transcript-format').TranscriptionResult
  type Record = import('../lib/transcript-format').PortableTranscriptRecord

  function wave(frequency: number) {
    const pcm = Buffer.alloc(44 + 32_000)
    pcm.write('RIFF', 0); pcm.writeUInt32LE(pcm.length - 8, 4); pcm.write('WAVEfmt ', 8)
    pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22)
    pcm.writeUInt32LE(16_000, 24); pcm.writeUInt32LE(32_000, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34)
    pcm.write('data', 36); pcm.writeUInt32LE(32_000, 40)
    for (let sample = 0; sample < 16_000; sample++) pcm.writeInt16LE(Math.round(1000 * Math.sin(sample * Math.PI * 2 * frequency / 16_000)), 44 + sample * 2)
    return pcm
  }
  const result = (text = 'Hello from Whisper.'): Result => ({
    text, segments: [{ start: 0, end: 1, text }], language: 'en', requestedLanguage: 'en',
    duration: 1, outcome: 'ready', model: 'ggml-base.bin',
  })
  const scan = async () => {
    const response = await scanCoursesDirectory({ maxConcurrency: 1 })
    assert.deepEqual(response.errors, [])
  }
  try {
    await writeFile(join(folder, 'old-one.wav'), wave(220))
    await writeFile(join(folder, 'old-two.wav'), wave(330))
    await scan()
    const course = await prisma.course.findFirstOrThrow({ where: { name: 'Fixture Course' } })
    await store.setCourseTranscriptionLanguage(course.id, 'en')
    process.env.TRANSCRIPTION_ENABLED = 'true'
    await store.initializeTranscriptionQueue()
    await new Promise(resolve => setTimeout(resolve, 10))
    await writeFile(join(folder, 'new.wav'), wave(440))
    await writeFile(join(folder, 'new.en.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nImported captions\n')
    await scan()
    const lesson = await prisma.lesson.findFirstOrThrow({ where: { fileName: 'new.wav' } })
    assert.equal(await prisma.transcriptionJob.count(), 1, 'Defer existing library, queue new imports')
    assert.equal((await prisma.transcriptionJob.findUniqueOrThrow({ where: { lessonId: lesson.id } })).requestedLanguage, 'en')
    await scan()
    assert.equal(await prisma.transcriptionJob.count(), 1, 'Repeated scans deduplicate jobs')

    const originalNames = ['new.en.vtt', 'new.wav', 'old-one.wav', 'old-two.wav']
    await chmod(join(folder, 'new.wav'), 0o444)
    await chmod(folder, 0o555)
    let calls = 0
    assert.equal(await store.processNextTranscription({ transcribe: async () => { calls++; return result() } }), true)
    assert.equal(calls, 1)
    let view = await store.getTranscriptView(lesson.id)
    assert.equal(view?.status, 'ready')
    assert.equal(view?.stale, false)
    assert.ok(view?.subtitleUrl?.includes('/transcript/subtitles.vtt?v='))
    await scan()
    assert.equal((await store.getTranscriptView(lesson.id))?.status, 'ready', 'Rescans preserve generated content')
    assert.equal(await prisma.subtitleTrack.count({ where: { lessonId: lesson.id } }), 1, 'Imported captions remain alongside generated captions')
    const { readdir } = await import('node:fs/promises')
    assert.deepEqual((await readdir(folder)).sort(), originalNames, 'No generated files are written beside media')
    const context = { params: Promise.resolve({ lessonId: lesson.id }) }
    const json = await transcriptGET(new Request('http://localhost/transcript'), context)
    assert.equal(json.status, 200)
    assert.equal((await json.json()).text, result().text)
    const vtt = await captionsGET(new Request('http://localhost/subtitles.vtt'), context)
    assert.equal(vtt.status, 200)
    assert.ok(vtt.headers.get('content-type')?.startsWith('text/vtt'))
    assert.match(await vtt.text(), /00:00:00\.000 --> 00:00:01\.000/)
    assert.equal(formatTimestampedTranscript(result().segments), '[00:00:00] Hello from Whisper.')
    await chmod(folder, 0o755)
    await chmod(join(folder, 'new.wav'), 0o644)

    await writeFile(join(folder, 'new.wav'), Buffer.concat([wave(440), Buffer.from([1])]))
    await store.queueLessonTranscription(lesson.id)
    view = await store.getTranscriptView(lesson.id)
    assert.equal(view?.stale, true)
    assert.equal(view?.subtitleUrl, null, 'Never publish old captions for changed media')
    for (let attempt = 0; attempt < 3; attempt++) {
      await prisma.transcriptionJob.update({ where: { lessonId: lesson.id }, data: { availableAt: new Date(0) } })
      await store.processNextTranscription({ transcribe: async () => { throw new Error('Service unavailable') } })
    }
    let job = await prisma.transcriptionJob.findUniqueOrThrow({ where: { lessonId: lesson.id } })
    assert.equal(job.status, 'failed')
    assert.equal(job.attempts, 3)
    assert.equal((await store.getTranscriptView(lesson.id))?.text, result().text, 'Failures retain prior successful text')
    await scan()
    assert.equal((await prisma.transcriptionJob.findUniqueOrThrow({ where: { lessonId: lesson.id } })).attempts, 3, 'Scans do not reset exhausted retries')
    await retryPOST(new Request('http://localhost/retry', { method: 'POST' }), context)
    const stopped = new AbortController()
    await store.processNextTranscription({ signal: stopped.signal, transcribe: async () => { stopped.abort(); throw new Error('Stopped') } })
    job = await prisma.transcriptionJob.findUniqueOrThrow({ where: { lessonId: lesson.id } })
    assert.equal(job.status, 'queued')
    assert.equal(job.attempts, 0, 'Graceful shutdown returns work without consuming retry budget')
    const abandoned = await store.claimTranscriptionJob()
    assert.ok(abandoned?.leaseToken)
    await prisma.transcriptionJob.update({ where: { lessonId: lesson.id }, data: { leaseExpiresAt: new Date(0) } })
    const recovered = await store.claimTranscriptionJob()
    assert.ok(recovered?.leaseToken)
    assert.notEqual(recovered?.leaseToken, abandoned?.leaseToken, 'An abandoned lease is fenced after restart')

    const path = join(folder, 'new.wav')
    const bundle: Record = {
      ...result('Imported from laptop.'), format: 'offlineacademy.transcript', version: 1, task: 'transcribe',
      model: 'faster-whisper-large-v3-int8-test',
      mediaSha256: await hashMedia(path), mediaBytes: (await stat(path)).size,
      relativePathHint: 'Another machine/renamed.wav', generatedAt: new Date().toISOString(),
    }
    await assert.rejects(() => store.importTranscriptBundleRecord({ ...bundle, requestedLanguage: 'it' }, { dryRun: true, replace: true }), /language/)
    let imported = await store.importTranscriptBundleRecord(bundle, { dryRun: true, replace: true })
    assert.equal(imported.imported, 1)
    assert.equal((await store.getTranscriptView(lesson.id))?.text, result().text, 'Dry run makes no changes')
    imported = await store.importTranscriptBundleRecord(bundle, { replace: true })
    assert.equal(imported.imported, 1)
    assert.equal(await prisma.transcriptionJob.count(), 0, 'Accepted imports fence running workers')
    assert.equal((await store.getTranscriptView(lesson.id))?.text, bundle.text)
    assert.equal((await store.getTranscriptView(lesson.id))?.stale, false, 'External model stays fresh while generation uses base')
    assert.equal((await captionsGET(new Request('http://localhost/subtitles.vtt'), context)).status, 200)
    process.env.WHISPER_MODEL = 'new-default-model'
    await scan()
    assert.equal((await store.getTranscriptView(lesson.id))?.stale, false, 'Changing default model preserves saved model identity')
    assert.equal(await prisma.transcriptionJob.count(), 0, 'Rescans do not replace a fresh external-model import')
    process.env.WHISPER_MODEL = 'ggml-base.bin'
    await store.setCourseTranscriptionLanguage(course.id, 'it')
    assert.equal((await store.getTranscriptView(lesson.id))?.stale, true)
    await store.setCourseTranscriptionLanguage(course.id, 'en')
    assert.equal((await store.getTranscriptView(lesson.id))?.stale, false)
    assert.equal(await prisma.transcriptionJob.count(), 0, 'Reverting language retires obsolete work and preserves imported results')
    imported = await store.importTranscriptBundleRecord(bundle)
    assert.equal(imported.skipped, 1, 'Identical import is idempotent')
    const info = await stat(path)
    await utimes(path, info.atime, new Date(info.mtimeMs + 5000))
    assert.equal((await store.getTranscriptView(lesson.id))?.stale, true)
    await store.importTranscriptBundleRecord(bundle)
    assert.equal((await store.getTranscriptView(lesson.id))?.stale, false, 'Identical bytes refresh machine-local fingerprint after copy/mtime changes')
    await copyFile(path, join(folder, 'renamed.wav'))
    const renamed = await prisma.lesson.create({ data: {
      title: 'Renamed media', slug: 'renamed', moduleId: lesson.moduleId,
      filePath: 'Fixture Course/renamed.wav', fileName: 'renamed.wav', mimeType: 'audio/wav', type: 'AUDIO',
    } })
    imported = await store.importTranscriptBundleRecord(bundle)
    assert.equal(imported.imported, 1, 'Bundle matches renamed media and a different lesson ID')
    assert.equal((await store.getTranscriptView(renamed.id))?.text, bundle.text)
    assert.equal((await store.importTranscriptBundleRecord({ ...bundle, mediaSha256: '0'.repeat(64) })).unmatched, 1)
    await assert.rejects(() => store.importTranscriptBundleRecord({ ...bundle, relativePathHint: '../escape.wav' }), /path/)

    await store.queueLessonTranscription(lesson.id, { force: true })
    let entered!: () => void, finish!: (value: Result) => void
    const started = new Promise<void>(resolve => { entered = resolve })
    const externalWork = new Promise<Result>(resolve => { finish = resolve })
    const running = store.processNextTranscription({ transcribe: async () => { entered(); return externalWork } })
    await started
    const replacement = { ...bundle, ...result('New laptop content.'), model: bundle.model, generatedAt: new Date().toISOString() }
    await store.importTranscriptBundleRecord(replacement, { replace: true })
    finish(result('Late worker content.'))
    await running
    assert.equal((await store.getTranscriptView(lesson.id))?.text, replacement.text, 'A late worker cannot overwrite an accepted laptop import')

    await store.queueLessonTranscription(lesson.id, { force: true })
    const enteredAgain = new Promise<void>(resolve => { entered = resolve })
    const workAgain = new Promise<Result>(resolve => { finish = resolve })
    const staleWorker = store.processNextTranscription({ transcribe: async () => { entered(); return workAgain } })
    await enteredAgain
    await writeFile(path, Buffer.concat([await readFile(path), Buffer.from([2])]))
    const changedBundle = { ...replacement, mediaSha256: await hashMedia(path), mediaBytes: (await stat(path)).size, text: 'Imported changed media.', segments: [{ start: 0, end: 1, text: 'Imported changed media.' }] }
    await store.importTranscriptBundleRecord(changedBundle, { replace: true })
    finish(result('Obsolete source response.'))
    await staleWorker
    assert.equal(await prisma.transcriptionJob.count(), 0, 'An obsolete worker cannot recreate a lease after a changed-source import')
    assert.equal((await store.getTranscriptView(lesson.id))?.text, changedBundle.text)
    assert.equal((await store.getTranscriptView(lesson.id))?.stale, false)

    const old = await prisma.lesson.findFirstOrThrow({ where: { fileName: 'old-one.wav' } })
    const otherModule = await prisma.module.create({ data: { name: 'Duplicate module', slug: 'duplicate', courseId: course.id } })
    const duplicate = await prisma.lesson.create({ data: {
      title: 'Duplicate', slug: 'duplicate', moduleId: otherModule.id, fileName: old.fileName,
      filePath: old.filePath, mimeType: old.mimeType, type: old.type,
    } })
    await prisma.lessonTranscript.create({ data: {
      lessonId: duplicate.id, text: 'Preserved transcript.', segmentsJson: JSON.stringify([{ start: 0, end: 1, text: 'Preserved transcript.' }]),
      language: 'en', requestedLanguage: 'en', model: 'ggml-base.bin', duration: 1,
      sourceFingerprint: await mediaFingerprint(join(root, old.filePath), old.filePath, 'en', 'ggml-base.bin'),
    } })
    await saveImportedLesson(course.id, { title: old.title, slug: old.slug, moduleId: old.moduleId, fileName: old.fileName, filePath: old.filePath, mimeType: old.mimeType, type: old.type })
    assert.equal((await store.getTranscriptView(old.id))?.text, 'Preserved transcript.', 'Duplicate consolidation preserves generated content')
    await unlink(join(root, old.filePath))
    const changed = await store.setCourseTranscriptionLanguage(course.id, 'it')
    assert.ok(changed.unavailable.includes(old.id))
    assert.equal((await prisma.transcriptionJob.findUniqueOrThrow({ where: { lessonId: renamed.id } })).requestedLanguage, 'it', 'Missing media does not prevent later lessons from updating')
    process.env.TRANSCRIPTION_ENABLED = 'false'
    assert.equal((await retryPOST(new Request('http://localhost/retry', { method: 'POST' }), context)).status, 503)

    const { PrismaClient } = await import('@prisma/client')
    const reopened = new PrismaClient()
    assert.ok(await reopened.lessonTranscript.count() >= 3, 'Content survives a fresh database connection')
    await reopened.$disconnect()
    assert.equal((await readFile(join(folder, 'old-two.wav'))).length, wave(330).length)
    console.log('Transcription integration passed: import queue, read-only media, rescans, endpoints, retries, restart recovery, portability, idempotence, stale content, race fencing and language changes.')
  } finally {
    await chmod(folder, 0o755).catch(() => {})
    await prisma.$disconnect()
    await rm(temporary, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
