import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { finishLessonUpload, lessonUploadDirectory, lessonVideoType, LessonUploadError, MAX_LESSON_UPLOAD_BYTES } from '@/lib/lesson-upload-storage'

// Keep every HTTP request comfortably below remote proxy body limits.
export const LESSON_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024
const SESSION_LIFETIME = 24 * 60 * 60 * 1000
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
type Session = { slug: string; fileName: string; size: number; received: number; updatedAt: number }
const pendingRoot = () => join(lessonUploadDirectory(), '.pending')

function sessionDirectory(id: string) {
  if (!SESSION_ID.test(id)) throw new LessonUploadError('Invalid upload session.', 400)
  return join(pendingRoot(), id)
}

async function saveSession(directory: string, session: Session) {
  await writeFile(join(directory, 'session.tmp'), JSON.stringify(session), { mode: 0o600 })
  await rename(join(directory, 'session.tmp'), join(directory, 'session.json'))
}

async function withSession<T>(slug: string, id: string, action: (directory: string, session: Session) => Promise<T>) {
  const directory = sessionDirectory(id)
  const lock = join(directory, '.lock')
  try { await mkdir(lock) }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST') throw new LessonUploadError('This upload is busy. Please try again.', 409)
    if (code === 'ENOENT') throw new LessonUploadError('This upload has expired. Choose the video again.', 404)
    throw error
  }
  try {
    const session: Session = JSON.parse(await readFile(join(directory, 'session.json'), 'utf8'))
    if (session.slug !== slug) throw new LessonUploadError('Upload not found.', 404)
    if (Date.now() - session.updatedAt > SESSION_LIFETIME) {
      await rm(directory, { recursive: true, force: true })
      throw new LessonUploadError('This upload has expired. Choose the video again.', 410)
    }
    return await action(directory, session)
  } finally { await rm(lock, { recursive: true, force: true }) }
}

/** Abandoned browser sessions expire without ever becoming library lessons. */
async function clearExpiredSessions() {
  for (const entry of await readdir(pendingRoot(), { withFileTypes: true })) {
    if (!entry.isDirectory() || !SESSION_ID.test(entry.name)) continue
    const directory = join(pendingRoot(), entry.name)
    try {
      if (Date.now() - (await stat(directory)).mtimeMs > SESSION_LIFETIME) {
        await rm(directory, { recursive: true, force: true })
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }
}

export async function startLessonUploadSession(slug: string, fileName: string, size: number) {
  lessonVideoType(fileName)
  if (!Number.isSafeInteger(size) || size <= 0) throw new LessonUploadError('Choose a video to upload.', 400)
  if (size > MAX_LESSON_UPLOAD_BYTES) throw new LessonUploadError('Choose a video smaller than 20 GB.', 413)
  await mkdir(pendingRoot(), { recursive: true })
  await clearExpiredSessions()
  const uploadId = randomUUID()
  const directory = sessionDirectory(uploadId)
  await mkdir(directory, { mode: 0o700 })
  try {
    await writeFile(join(directory, 'video'), '', { flag: 'wx', mode: 0o600 })
    await saveSession(directory, { slug, fileName, size, received: 0, updatedAt: Date.now() })
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
  return { uploadId, chunkSize: LESSON_UPLOAD_CHUNK_BYTES }
}

export async function appendLessonUploadChunk(slug: string, id: string, offset: number, request: Request) {
  return withSession(slug, id, async (directory, session) => {
    if (!Number.isSafeInteger(offset) || offset !== session.received) {
      throw new LessonUploadError('The upload position has changed. Choose the video again.', 409)
    }
    const expected = Math.min(LESSON_UPLOAD_CHUNK_BYTES, session.size - offset)
    if (!request.body || expected <= 0) throw new LessonUploadError('No video data was sent.', 400)
    const length = request.headers.get('content-length')
    if (length !== null && (!/^\d+$/.test(length) || Number(length) !== expected)) {
      throw new LessonUploadError('The video chunk is incomplete. Please try again.', 400)
    }
    let received = 0
    const limiter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length
        callback(received > expected ? new LessonUploadError('The video chunk is too large.', 413) : null, chunk)
      },
    })
    const video = join(directory, 'video')
    try {
      await pipeline(Readable.fromWeb(request.body as import('node:stream/web').ReadableStream), limiter,
        createWriteStream(video, { flags: 'r+', start: offset }), { signal: request.signal })
      if (received !== expected) throw new LessonUploadError('The video chunk is incomplete. Please try again.', 400)
      request.signal.throwIfAborted()
      await saveSession(directory, { ...session, received: offset + received, updatedAt: Date.now() })
    } catch (error) {
      // A broken connection must not advance the committed offset or corrupt retries.
      await truncate(video, offset)
      if ((error as NodeJS.ErrnoException).code === 'ENOSPC') {
        throw new LessonUploadError('There is not enough disk space to upload this video.', 507)
      }
      throw error
    }
    return { received: offset + received }
  })
}

export async function completeLessonUploadSession(slug: string, id: string, fileName: string, signal: AbortSignal) {
  return withSession(slug, id, async (directory, session) => {
    if (session.fileName !== fileName) throw new LessonUploadError('The selected video has changed. Choose it again.', 409)
    if (session.received !== session.size || (await stat(join(directory, 'video'))).size !== session.size) {
      throw new LessonUploadError('The video upload is incomplete. Please try again.', 409)
    }
    signal.throwIfAborted()
    const { extension } = lessonVideoType(fileName)
    const absolutePath = join(lessonUploadDirectory(), `${id}${extension}`)
    await rename(join(directory, 'video'), absolutePath)
    try {
      const upload = await finishLessonUpload(absolutePath, fileName, signal)
      await rm(directory, { recursive: true, force: true })
      return upload
    } catch (error) {
      await rm(absolutePath, { force: true })
      await rm(directory, { recursive: true, force: true })
      throw error
    }
  })
}

export async function cancelLessonUploadSession(slug: string, id: string) {
  await withSession(slug, id, directory => rm(directory, { recursive: true, force: true }))
}
