import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, realpath, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { runMediaProcess } from '@/lib/media-process'

// A reserved virtual path keeps uploads playable without writing to imported,
// potentially read-only course directories. Files live beside the SQLite DB.
const UPLOAD_PREFIX = '.offlineacademy-uploads/'
const UPLOAD_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:mp4|mkv|webm|mov|avi|m4v|flv|wmv)$/
export const MAX_LESSON_UPLOAD_BYTES = 20 * 1024 * 1024 * 1024
const VIDEO_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska',
  '.webm': 'video/webm', '.mov': 'video/quicktime', '.avi': 'video/x-msvideo',
  '.flv': 'video/x-flv', '.wmv': 'video/x-ms-wmv',
}

export class LessonUploadError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export function lessonVideoType(fileName: string) {
  const extension = extname(fileName).toLowerCase()
  const mimeType = VIDEO_TYPES[extension]
  if (!mimeType) throw new LessonUploadError('Choose an MP4, MKV, WebM, MOV, AVI, M4V, FLV or WMV video.', 415)
  return { extension, mimeType }
}

/** Inspect a completed file before making it available as a lesson. */
export async function finishLessonUpload(absolutePath: string, fileName: string, signal: AbortSignal) {
  const { mimeType } = lessonVideoType(fileName)
  const controller = new AbortController()
  const abort = () => controller.abort(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(() => controller.abort(new Error('Video validation timed out.')), 30_000)
  let duration: number | null = null
  try {
    if (signal.aborted) abort()
    const result = await runMediaProcess(process.env.FFPROBE_PATH || 'ffprobe', [
      '-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', absolutePath,
    ], controller.signal)
    const metadata = JSON.parse(result.stdout) as { streams?: { codec_type?: string }[]; format?: { duration?: string } }
    if (!metadata.streams?.some(stream => stream.codec_type === 'video')) {
      throw new LessonUploadError('This file does not contain a video. Choose a lesson video.', 415)
    }
    const seconds = Number(metadata.format?.duration)
    if (Number.isFinite(seconds) && seconds > 0) duration = Math.max(1, Math.round(seconds))
  } catch (error) {
    if (signal.aborted) throw error
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new LessonUploadError('FFprobe is required to upload lessons. Install it on the server and try again.', 503)
    }
    if (error instanceof LessonUploadError) throw error
    throw new LessonUploadError('This video could not be read. Try another video file.', 415)
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', abort)
  }
  return {
    filePath: UPLOAD_PREFIX + basename(absolutePath), absolutePath, mimeType, duration,
    remove: () => rm(absolutePath, { force: true }),
  }
}

export function lessonUploadDirectory() {
  const configured = process.env.LESSON_UPLOAD_DIR?.trim()
  if (configured) return resolve(configured)
  const url = process.env.DATABASE_URL || ''
  if (!url.startsWith('file:') || url === 'file::memory:') {
    throw new LessonUploadError('Configure LESSON_UPLOAD_DIR to store uploaded lessons.', 503)
  }
  const database = url.slice(5).split('?')[0]
  return join(dirname(isAbsolute(database) ? database : resolve('prisma', database)), 'lesson-uploads')
}

export function isLessonUploadPath(filePath: string) {
  return filePath.startsWith(UPLOAD_PREFIX)
}

export function lessonUploadFileName(filePath: string) {
  const name = filePath.slice(UPLOAD_PREFIX.length)
  if (!isLessonUploadPath(filePath) || !UPLOAD_NAME.test(name)) {
    throw new LessonUploadError('Invalid uploaded lesson path.', 403)
  }
  return name
}

export async function resolveLessonUpload(filePath: string) {
  const name = lessonUploadFileName(filePath)
  const root = await realpath(lessonUploadDirectory())
  const actual = await realpath(join(root, name))
  if (!actual.startsWith(root + sep) || !(await stat(actual)).isFile()) {
    throw new LessonUploadError('Uploaded lesson is unavailable.', 403)
  }
  return actual
}

export async function removeLessonUpload(filePath: string) {
  if (!isLessonUploadPath(filePath)) return
  try {
    const actual = await resolveLessonUpload(filePath)
    await rm(actual, { force: true })
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code || '')) return
    throw error
  }
}

/** Stream large lectures to disk with backpressure; never buffer the whole video. */
export async function createLessonUpload(request: Request, fileName: string) {
  const { extension } = lessonVideoType(fileName)
  if (!request.body) throw new LessonUploadError('Choose a video to upload.', 400)
  const declaredLength = request.headers.get('content-length')
  if (declaredLength !== null && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > MAX_LESSON_UPLOAD_BYTES)) {
    throw new LessonUploadError('Choose a video smaller than 20 GB.', 413)
  }
  if (request.headers.get('content-type')?.startsWith('multipart/')) {
    throw new LessonUploadError('Send the video as the upload body.', 415)
  }
  request.signal.throwIfAborted()
  await mkdir(lessonUploadDirectory(), { recursive: true })
  const root = await realpath(lessonUploadDirectory())
  const name = `${randomUUID()}${extension}`
  const absolutePath = join(root, name)
  const remove = () => rm(absolutePath, { force: true })
  let size = 0
  try {
    const limiter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length
        callback(size > MAX_LESSON_UPLOAD_BYTES
          ? new LessonUploadError('Choose a video smaller than 20 GB.', 413) : null, chunk)
      },
    })
    await pipeline(Readable.fromWeb(request.body as import('node:stream/web').ReadableStream), limiter,
      createWriteStream(absolutePath, { flags: 'wx', mode: 0o600 }), { signal: request.signal })
    if (!size) throw new LessonUploadError('The video is empty. Choose a video to upload.', 400)
    if (declaredLength !== null && size !== Number(declaredLength)) {
      throw new LessonUploadError('The video upload was interrupted. Please try again.', 400)
    }

    return await finishLessonUpload(absolutePath, fileName, request.signal)
  } catch (error) {
    await remove()
    if ((error as NodeJS.ErrnoException).code === 'ENOSPC') {
      throw new LessonUploadError('There is not enough disk space to upload this video.', 507)
    }
    throw error
  }
}
