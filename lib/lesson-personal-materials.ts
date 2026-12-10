import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'

export const MAX_LESSON_NOTE_LENGTH = 50_000
export const MAX_LESSON_PDF_BYTES = 20 * 1024 * 1024

export class LessonMaterialError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export async function requireVisibleLesson(lessonId: string) {
  const lesson = await prisma.lesson.findFirst({
    where: { id: lessonId, module: { course: { hidden: false } } },
    select: { module: { select: { courseId: true } } },
  })
  if (!lesson) throw new LessonMaterialError('Lesson not found.', 404)
  return lesson.module.courseId
}

export async function readLimitedMaterialBody(request: NextRequest, limit: number, message: string, signal?: AbortSignal) {
  if (Number(request.headers.get('content-length')) > limit) throw new LessonMaterialError(message, 413)
  const reader = request.body?.getReader()
  if (!reader) throw new LessonMaterialError('No content was provided.', 400)
  const chunks: Uint8Array[] = []
  let size = 0
  const stopReading = () => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener('abort', stopReading, { once: true })
  try {
    if (signal?.aborted) { stopReading(); signal.throwIfAborted() }
    while (true) {
      const { done, value } = await reader.read()
      signal?.throwIfAborted()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        throw new LessonMaterialError(message, 413)
      }
      chunks.push(value)
    }
  } finally { signal?.removeEventListener('abort', stopReading); reader.releaseLock() }
  return Buffer.concat(chunks)
}

export async function readLessonNote(request: NextRequest) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new LessonMaterialError('Send the note as JSON.', 415)
  }
  // JSON escapes can take up to six bytes per character, plus the field name.
  const body = await readLimitedMaterialBody(request, MAX_LESSON_NOTE_LENGTH * 6 + 1024, 'The note is too large. Use up to 50,000 characters.')
  let parsed: unknown
  try { parsed = JSON.parse(body.toString('utf8')) } catch { throw new LessonMaterialError('The note could not be read. Please try again.', 400) }
  if (!parsed || typeof parsed !== 'object' || !('content' in parsed) || typeof parsed.content !== 'string') {
    throw new LessonMaterialError('Provide the note text in the content field.', 400)
  }
  if (parsed.content.length > MAX_LESSON_NOTE_LENGTH) throw new LessonMaterialError('Use up to 50,000 characters for a lesson note.', 400)
  return parsed.content
}

export async function readMaterialUpload(request: NextRequest, limit: number, label: string, signal?: AbortSignal) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('multipart/form-data;')) {
    throw new LessonMaterialError(`Choose a ${label} to upload.`, 415)
  }
  const sizeError = `The ${label} must be 20 MB or smaller.`
  const body = await readLimitedMaterialBody(request, limit + 64 * 1024, sizeError, signal)
  const form = await new Response(new Uint8Array(body), {
    headers: { 'Content-Type': request.headers.get('content-type') || '' },
  }).formData().catch(() => { throw new LessonMaterialError('The upload could not be read. Please choose the file again.', 400) })
  const files = form.getAll('file')
  const file = files[0]
  if (files.length !== 1 || !file || typeof file === 'string' || file.size === 0) throw new LessonMaterialError(`Choose one non-empty ${label} to upload.`, 400)
  if (file.size > limit) throw new LessonMaterialError(sizeError, 413)
  return { file, form }
}

export function sanitizeMaterialName(name: string) {
  return name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f]/g, '').trim()
}

export function hasPdfHeader(data: Buffer) {
  return /^%PDF-\d\.\d/.test(data.subarray(0, 8).toString('ascii'))
}

export async function readLessonPdf(request: NextRequest, signal?: AbortSignal) {
  const { file } = await readMaterialUpload(request, MAX_LESSON_PDF_BYTES, 'PDF', signal)
  if (!file.name.toLowerCase().endsWith('.pdf') || (file.type && file.type !== 'application/pdf' && file.type !== 'application/octet-stream')) {
    throw new LessonMaterialError('Only PDF files are supported.', 415)
  }
  const data = Buffer.from(await file.arrayBuffer())
  if (!hasPdfHeader(data)) throw new LessonMaterialError('This file is not a valid PDF.', 415)
  const title = Array.from(sanitizeMaterialName(file.name)).slice(0, 240).join('') || 'Lesson.pdf'
  return { title, size: data.byteLength, data }
}

export const attachmentMetadataSelect = { id: true, title: true, size: true, createdAt: true } as const

export function materialJson(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } })
}

export function materialErrorResponse(error: unknown) {
  if (error instanceof LessonMaterialError) return materialJson({ error: error.message }, error.status)
  console.error('Lesson material error:', error)
  return materialJson({ error: 'Could not save or load materials. Please try again.' }, 500)
}

export function fileContentDisposition(title: string, download: boolean, defaultName = 'Download') {
  const fallback = title.replace(/[^\x20-\x7e]|["\\]/g, '_') || defaultName
  const encoded = encodeURIComponent(title).replace(/['()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${download ? 'attachment' : 'inline'}; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

export function pdfContentDisposition(title: string, download: boolean) {
  return fileContentDisposition(title, download, 'Lesson.pdf')
}
