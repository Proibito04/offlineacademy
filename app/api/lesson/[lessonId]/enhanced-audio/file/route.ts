import { NextRequest, NextResponse } from 'next/server'
import { open, type FileHandle } from 'node:fs/promises'
import { enhancedAudioPath, getAudioEnhancementView } from '@/lib/audio-enhancement-store'
import { fileResponseStream } from '@/lib/file-response-stream'
import { audioErrorResponse } from '@/lib/audio-enhancement-response'
import { prisma } from '@/lib/prisma'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest, { params }: { params: Promise<{ lessonId: string }> }) {
  let file: FileHandle | undefined
  try {
    // Check lesson visibility and source/preset freshness on every range request.
    const { lessonId } = await params
    const view = await getAudioEnhancementView(lessonId)
    const version = view.video ? new URL(view.video.url, request.url).searchParams.get('v') : null
    if (view.status !== 'ready' || !version || request.nextUrl.searchParams.get('v') !== version) {
      return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'private, no-store' } })
    }
    const job = await prisma.audioEnhancementJob.findUniqueOrThrow({ where: { lessonId } })
    // A regeneration between the checks must never serve a different version.
    if (job.status !== 'ready' || job.outputFile?.split('/')[0] !== version) return new NextResponse(null, { status: 404 })
    const original = request.nextUrl.searchParams.get('original') === '1'
    const name = original ? job.originalAudioFile : job.outputFile
    if (!name) return new NextResponse(null, { status: 404 })
    file = await open(await enhancedAudioPath(name), 'r')
    const size = (await file.stat()).size
    const headers = { 'Content-Type': original ? name.endsWith('.m4a') ? 'audio/mp4' : 'audio/x-matroska' : view.video!.contentType,
      'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      ...(original ? { 'Content-Disposition': `attachment; filename="audio-originale.${name.endsWith('.m4a') ? 'm4a' : 'mka'}"` }
        : request.nextUrl.searchParams.get('download') === '1' ? { 'Content-Disposition': `attachment; filename="video-audio-migliorato.${name.endsWith('.mp4') ? 'mp4' : 'mkv'}"` } : {}) }
    if (request.method === 'HEAD') return new NextResponse(null, { headers: { ...headers, 'Content-Length': String(size) } })
    const range = request.headers.get('range')
    let start = 0, end = size - 1
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range)
      start = match?.[1] ? Number(match[1]) : 0
      end = match?.[2] ? Number(match[2]) : size - 1
      const suffix = Boolean(match && !match[1] && match[2])
      if (suffix) { start = Math.max(0, size - end); end = size - 1 }
      if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
          (suffix && Number(match[2]) <= 0) || (suffix && !Number.isSafeInteger(Number(match[2]))) || start >= size || end < start) {
        return new NextResponse(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } })
      }
      end = Math.min(end, size - 1)
    }
    const body = fileResponseStream(file, start, end, request.signal)
    file = undefined
    return new NextResponse(body, { status: range ? 206 : 200, headers: {
      ...headers, 'Content-Length': String(end - start + 1), ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    } })
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code || '')) return new NextResponse(null, { status: 404 })
    return audioErrorResponse(error)
  } finally { await file?.close() }
}

export const HEAD = GET
