import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, open, readFile, readdir, rm, stat, truncate, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { runMediaProcess } from '@/lib/media-process'
import { resolveLessonUpload } from '@/lib/lesson-upload-storage'
import { LESSON_UPLOAD_CHUNK_BYTES } from '@/lib/lesson-upload-sessions'
import { POST as startUpload } from '@/app/api/courses/[slug]/lessons/uploads/route'
import { PUT as appendChunk, DELETE as cancelUpload } from '@/app/api/courses/[slug]/lessons/uploads/[uploadId]/route'
import { POST as addLesson } from '@/app/api/courses/[slug]/lessons/route'

// Run with --conditions=react-server and an empty SQLite database under /tmp.
async function main() {
  assert.match(process.env.DATABASE_URL || '', /^file:\/tmp\//, 'Use a disposable database under /tmp.')
  assert.equal(await prisma.course.count(), 0, 'Use an empty database.')
  const directory = await mkdtemp(join(tmpdir(), 'offlineacademy-chunked-uploads-'))
  const originalUploads = process.env.LESSON_UPLOAD_DIR
  const originalTranscription = process.env.TRANSCRIPTION_ENABLED
  process.env.LESSON_UPLOAD_DIR = join(directory, 'uploads')
  process.env.TRANSCRIPTION_ENABLED = 'false'
  const slug = 'chunk-upload-test'
  const context = { params: Promise.resolve({ slug }) }
  const endpoint = `http://localhost/api/courses/${slug}/lessons`
  const uploadContext = (uploadId: string, course = slug) => ({ params: Promise.resolve({ slug: course, uploadId }) })
  const start = (size: number, fileName = 'lecture.mp4', course = slug) => startUpload(new NextRequest(`${endpoint}/uploads`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileName, size }),
  }), { params: Promise.resolve({ slug: course }) })
  const append = (uploadId: string, offset: number, body: Uint8Array, course = slug) => appendChunk(new NextRequest(`${endpoint}/uploads/${uploadId}?offset=${offset}`, {
    method: 'PUT', body: new Uint8Array(body), headers: { 'Content-Type': 'application/octet-stream' },
  }), uploadContext(uploadId, course))
  const finish = (uploadId: string, fileName = 'lecture.mp4') => addLesson(new NextRequest(`${endpoint}?${new URLSearchParams({
    title: '250 MB remote lecture', fileName, uploadId,
  })}`, { method: 'POST' }), context)
  const cancel = (uploadId: string) => cancelUpload(new NextRequest(`${endpoint}/uploads/${uploadId}`, { method: 'DELETE' }), uploadContext(uploadId))
  const sessionDirectory = (uploadId: string) => join(process.env.LESSON_UPLOAD_DIR!, '.pending', uploadId)
  const hash = async (path: string) => {
    const digest = createHash('sha256')
    for await (const chunk of createReadStream(path)) digest.update(chunk)
    return digest.digest('hex')
  }
  try {
    await prisma.course.create({ data: { name: 'Chunk upload test', slug, path: join(directory, 'course') } })
    for (const response of [await start(0), await start(20 * 1024 ** 3 + 1), await start(10, 'bad.exe'), await start(10, 'lecture.mp4', 'missing')]) {
      assert(response.status >= 400 && response.status < 500)
    }

    const size = 250 * 1024 * 1024
    const source = join(directory, 'source.mp4')
    await runMediaProcess(process.env.FFMPEG_PATH || 'ffmpeg', [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=128x72:r=10',
      '-t', '1', '-c:v', 'mpeg4', '-movflags', '+faststart', source,
    ])
    // A legitimate MP4 free box makes a large fixture without expensive encoding.
    const originalSize = (await stat(source)).size
    const freeBox = Buffer.alloc(8)
    freeBox.writeUInt32BE(size - originalSize, 0)
    freeBox.write('free', 4)
    const handle = await open(source, 'r+')
    try { await handle.write(freeBox, 0, freeBox.length, originalSize) }
    finally { await handle.close() }
    await truncate(source, size)

    const started = await start(size)
    assert.equal(started.status, 201, await started.clone().text())
    const { uploadId, chunkSize } = await started.json()
    assert.equal(chunkSize, LESSON_UPLOAD_CHUNK_BYTES)
    assert(chunkSize < 100 * 1024 * 1024, 'Requests must fit below the remote proxy limit.')
    assert.equal((await finish(uploadId)).status, 409, 'Incomplete uploads must not create lessons.')
    assert.equal((await append(uploadId, 0, new Uint8Array(10), 'another-course')).status, 404)
    assert.equal((await append(uploadId, 1, new Uint8Array(10))).status, 409)
    assert.equal((await append(uploadId, 0, new Uint8Array(10))).status, 400, 'Short chunks must roll back.')
    assert.equal((await stat(join(sessionDirectory(uploadId), 'video'))).size, 0)
    assert.equal(JSON.parse(await readFile(join(sessionDirectory(uploadId), 'session.json'), 'utf8')).received, 0)
    assert.equal((await append(uploadId, 0, new Uint8Array(chunkSize + 1))).status, 413)
    assert.equal((await stat(join(sessionDirectory(uploadId), 'video'))).size, 0)
    const input = await open(source, 'r')
    let chunks = 0
    try {
      for (let offset = 0; offset < size; offset += chunkSize) {
        const bytes = Buffer.alloc(Math.min(chunkSize, size - offset))
        await input.read(bytes, 0, bytes.length, offset)
        const response = await append(uploadId, offset, bytes)
        assert.equal(response.status, 200, await response.clone().text())
        assert.equal((await response.json()).received, offset + bytes.length)
        chunks++
      }
    } finally { await input.close() }
    assert(chunks > 1)
    assert.equal(await prisma.lesson.count(), 0, 'Receiving chunks must not create partial lessons.')
    assert.equal((await finish(uploadId, 'different.mp4')).status, 409)
    const completed = await finish(uploadId)
    assert.equal(completed.status, 201, await completed.clone().text())
    const lesson = (await completed.json()).lesson
    const stored = await resolveLessonUpload(lesson.filePath)
    assert.equal((await stat(stored)).size, size)
    assert.equal(await hash(stored), await hash(source), 'Assembly must preserve every byte across chunk boundaries.')
    assert.equal(lesson.duration, 1)
    assert.equal(await prisma.lessonNotification.count({ where: { lessonId: lesson.id } }), 1)
    assert.equal((await finish(uploadId)).status, 404, 'Finalization replay must not duplicate a lesson.')
    assert.equal(await prisma.lesson.count(), 1)
    await assert.rejects(() => stat(sessionDirectory(uploadId)), { code: 'ENOENT' })

    const cancelled = (await (await start(chunkSize + 1)).json()).uploadId
    assert.equal((await append(cancelled, 0, new Uint8Array(chunkSize))).status, 200)
    assert.equal((await cancel(cancelled)).status, 204)
    await assert.rejects(() => stat(sessionDirectory(cancelled)), { code: 'ENOENT' })

    const interrupted = (await (await start(chunkSize)).json()).uploadId
    const controller = new AbortController()
    const body = new ReadableStream<Uint8Array>({ start(stream) { stream.enqueue(new Uint8Array(1024)) } })
    const inFlight = appendChunk(new NextRequest(`${endpoint}/uploads/${interrupted}?offset=0`, {
      method: 'PUT', body, signal: controller.signal, ...({ duplex: 'half' } as {}),
    }), uploadContext(interrupted))
    for (let attempt = 0; ; attempt++) {
      if ((await stat(join(sessionDirectory(interrupted), 'video'))).size > 0) break
      assert(attempt < 100, 'The interrupted stream should begin writing.')
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.equal((await append(interrupted, 0, new Uint8Array(chunkSize))).status, 409, 'Concurrent writes must be excluded.')
    controller.abort()
    // A client disconnect has no response consumer; suppress the expected diagnostic.
    const originalError = console.error
    try { console.error = () => {}; await inFlight }
    finally { console.error = originalError }
    assert.equal((await stat(join(sessionDirectory(interrupted), 'video'))).size, 0, 'An aborted stream must roll back partial bytes.')
    assert.equal(JSON.parse(await readFile(join(sessionDirectory(interrupted), 'session.json'), 'utf8')).received, 0)
    assert.equal((await cancel(interrupted)).status, 204)

    const abandoned = (await (await start(chunkSize)).json()).uploadId
    const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000)
    await utimes(sessionDirectory(abandoned), yesterday, yesterday)
    const fresh = (await (await start(chunkSize)).json()).uploadId
    await assert.rejects(() => stat(sessionDirectory(abandoned)), { code: 'ENOENT' })
    assert.equal((await cancel(fresh)).status, 204)
    const invalid = (await (await start(16)).json()).uploadId
    assert.equal((await append(invalid, 0, new Uint8Array(16))).status, 200)
    assert.equal((await finish(invalid)).status, 415)
    await assert.rejects(() => stat(sessionDirectory(invalid)), { code: 'ENOENT' })
    assert.deepEqual(await readdir(join(process.env.LESSON_UPLOAD_DIR, '.pending')), [])
    assert.equal((await append('../escape', 0, new Uint8Array(16))).status, 400)
    console.log(`Chunked upload verification passed: 250 MB in ${chunks} bounded requests, byte-for-byte assembly, incomplete/oversize/out-of-order rejection, course isolation, cancellation, interrupted/concurrent writes, validation, finalization replay and expiry cleanup.`)
  } finally {
    if (originalUploads === undefined) delete process.env.LESSON_UPLOAD_DIR
    else process.env.LESSON_UPLOAD_DIR = originalUploads
    if (originalTranscription === undefined) delete process.env.TRANSCRIPTION_ENABLED
    else process.env.TRANSCRIPTION_ENABLED = originalTranscription
    await rm(directory, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => prisma.$disconnect())
