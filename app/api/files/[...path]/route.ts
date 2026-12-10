import { NextRequest, NextResponse } from 'next/server'
import { open, readFile, realpath, stat, type FileHandle } from 'fs/promises'
import { basename, join, resolve, sep } from 'path'
import { getCoursesRootPath } from '@/lib/course-settings'
import { convertSrtToVtt } from '@/lib/subtitles'
import { fileResponseStream } from '@/lib/file-response-stream'
import { isLessonUploadPath, lessonUploadDirectory, lessonUploadFileName, LessonUploadError } from '@/lib/lesson-upload-storage'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  let file: FileHandle | undefined
  try {
    const { path: pathSegments } = await params
    const filePath = pathSegments.join('/')
    
    // Security: resolve and validate path is within COURSES_ROOT
    const uploaded = isLessonUploadPath(filePath)
    const coursesRoot = resolve(uploaded ? lessonUploadDirectory() : await getCoursesRootPath())
    const requestedPath = resolve(join(coursesRoot, uploaded ? lessonUploadFileName(filePath) : filePath))
    
    // Prevent directory traversal
    if (!requestedPath.startsWith(coursesRoot + sep)) {
      return new NextResponse('Forbidden', { status: 403 })
    }
    
    const exists = async (path: string) => {
      try { await stat(path); return true }
      catch (error) {
        if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code || '')) return false
        throw error
      }
    }

    // Helper: try to find file with alternative extensions (e.g., .svg vs .png)
    const findActualFile = async (basePath: string): Promise<string | null> => {
      const extensions = ['.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp']
      for (const ext of extensions) {
        const tryPath = basePath.replace(/\.[^.]+$/, '') + ext
        if (await exists(tryPath)) return tryPath
      }
      return null
    }
    
    // Check if file exists
    let actualPath = requestedPath
    if (!await exists(actualPath)) {
      // Try alternative extensions (for thumbnails with wrong extension requests)
      const foundPath = await findActualFile(requestedPath)
      if (foundPath) {
        actualPath = foundPath
      } else {
        return new NextResponse('Not Found', { status: 404 })
      }
    }
    
    const realRoot = await realpath(coursesRoot)
    const realFile = await realpath(actualPath)
    if (!realFile.startsWith(realRoot + sep)) return new NextResponse('Forbidden', { status: 403 })
    const stats = await stat(realFile)
    
    // Don't serve directories
    if (!stats.isFile()) {
      return new NextResponse('Forbidden', { status: 403 })
    }
    
    const fileSize = stats.size
    const range = request.headers.get('range')
    
    // Determine content type from ACTUAL file extension
    const actualExt = actualPath.split('.').pop()?.toLowerCase()
    const mimeTypes: Record<string, string> = {
      mp4: 'video/mp4',
      mkv: 'video/x-matroska',
      webm: 'video/webm',
      mov: 'video/quicktime',
      avi: 'video/x-msvideo',
      m4v: 'video/mp4',
      flv: 'video/x-flv',
      wmv: 'video/x-ms-wmv',
      mp3: 'audio/mpeg',
      wav: 'audio/wav',
      m4a: 'audio/mp4',
      pdf: 'application/pdf',
      md: 'text/markdown; charset=utf-8',
      html: 'text/html; charset=utf-8',
      htm: 'text/html; charset=utf-8',
      json: 'application/json; charset=utf-8',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      gif: 'image/gif',
      webp: 'image/webp',
      srt: 'text/plain; charset=utf-8',
      vtt: 'text/vtt; charset=utf-8',
      txt: 'text/plain; charset=utf-8',
    }
    const contentType = mimeTypes[actualExt || ''] || 'application/octet-stream'

    const download = request.nextUrl.searchParams.get('download') === '1'
    const filename = basename(actualPath)
    const disposition = (name: string, forceDownload = download) => {
      const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, '_')
      const encoded = encodeURIComponent(name).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())
      return `${forceDownload ? 'attachment' : 'inline'}; filename="${fallback}"; filename*=UTF-8''${encoded}`
    }
    const headers: Record<string, string> = {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-cache, no-transform',
      'Content-Disposition': disposition(filename),
      'X-Content-Type-Options': 'nosniff',
    }
    if (actualExt === 'html' || actualExt === 'htm') {
      headers['Content-Security-Policy'] = "sandbox allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads; script-src 'none'; object-src 'none'; base-uri 'self'"
    }

    // Browsers expect WebVTT for <track>; explicit downloads retain the source SRT.
    if (actualExt === 'srt' && !download) {
      const vttContent = convertSrtToVtt(await readFile(actualPath, 'utf8'))
      return new NextResponse(request.method === 'HEAD' ? null : vttContent, {
        headers: {
          ...headers,
          'Content-Length': Buffer.byteLength(vttContent, 'utf8').toString(),
          'Content-Type': 'text/vtt; charset=utf-8',
          'Content-Disposition': disposition(filename.replace(/\.srt$/i, '.vtt')),
        },
      })
    }

    // HEAD must not open a stream or download the video just to read its headers.
    if (request.method === 'HEAD') {
      return new NextResponse(null, { headers: { ...headers, 'Content-Length': String(fileSize) } })
    }

    let start = 0
    let end = fileSize - 1
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range)
      start = match?.[1] ? Number(match[1]) : 0
      end = match?.[2] ? Number(match[2]) : fileSize - 1
      if (match && !match[1] && match[2]) {
        const suffixLength = Number(match[2])
        if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
          return new NextResponse(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${fileSize}` } })
        }
        start = Math.max(0, fileSize - suffixLength)
        end = fileSize - 1
      }
      if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
        || start >= fileSize || end < start) {
        return new NextResponse(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${fileSize}` } })
      }
      end = Math.min(end, fileSize - 1)
    }

    if (fileSize === 0) return new NextResponse(null, { headers: { ...headers, 'Content-Length': '0' } })

    // Open before sending headers so missing/unreadable files return a real HTTP
    // error. The web stream honours backpressure and closes on client cancellation.
    file = await open(realFile, 'r')
    const body = fileResponseStream(file, start, end, request.signal)
    file = undefined // The stream now owns and automatically closes the handle.
    return new NextResponse(body, {
      status: range ? 206 : 200,
      headers: {
        ...headers,
        'Content-Length': String(end - start + 1),
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${fileSize}` } : {}),
      },
    })
  } catch (error) {
    if (error instanceof LessonUploadError) return new NextResponse(error.message, { status: error.status })
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return new NextResponse('Not Found', { status: 404 })
    if (code === 'EACCES' || code === 'EPERM') return new NextResponse('Forbidden', { status: 403 })
    console.error('File serve error:', error)
    return new NextResponse('Internal Server Error', { status: 500 })
  } finally {
    await file?.close()
  }
}

export const HEAD = GET
