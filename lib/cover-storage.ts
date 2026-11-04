import { createHash } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import sharp from 'sharp'

export class CoverError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export async function readCoverBody(request: NextRequest, limit = 10 * 1024 * 1024 + 64 * 1024) {
  if (Number(request.headers.get('content-length')) > limit) throw new CoverError('The cover is too large. Images must be under 10 MB.', 413)
  const reader = request.body?.getReader()
  if (!reader) throw new CoverError('No cover was provided.', 400)
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) { await reader.cancel(); throw new CoverError('The cover is too large. Images must be under 10 MB.', 413) }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  return Buffer.concat(chunks)
}

export async function readUploadedCover(request: NextRequest) {
  const body = await readCoverBody(request)
  const form = await new Response(new Uint8Array(body), { headers: { 'Content-Type': request.headers.get('content-type') || '' } }).formData()
    .catch(() => { throw new CoverError('Could not read the upload. Please choose the image again.', 400) })
  const file = form.get('image')
  if (!file || typeof file === 'string' || file.size === 0) throw new CoverError('Choose an image to upload.', 400)
  if (file.size > 10 * 1024 * 1024) throw new CoverError('Choose an image smaller than 10 MB.', 413)
  try {
    const image = sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: 40_000_000, animated: false })
    const metadata = await image.metadata()
    if (!metadata.format || !['jpeg', 'png', 'webp', 'gif'].includes(metadata.format)) throw new CoverError('Use a JPG, PNG, WebP or GIF image.', 415)
    return await image.rotate().resize(1280, 720, { fit: 'cover', position: 'centre' }).webp({ quality: 85 }).toBuffer()
  } catch (error) {
    if (error instanceof CoverError) throw error
    throw new CoverError('This image could not be read. Try a JPG, PNG, WebP or GIF under 40 megapixels.', 400)
  }
}

export function coverVersion(data: Uint8Array) {
  return createHash('sha256').update(data).digest('hex').slice(0, 16)
}

export function coverImageResponse(request: NextRequest, cover: { data: Uint8Array; contentType: string } | null | undefined) {
  if (!cover) return new NextResponse(null, { status: 404 })
  const version = coverVersion(cover.data)
  const etag = `"${version}"`
  const headers = {
    'Content-Type': cover.contentType,
    'Cache-Control': request.nextUrl.searchParams.get('v') === version ? 'private, max-age=31536000, immutable' : 'private, no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    ETag: etag,
  }
  return request.headers.get('if-none-match') === etag ? new NextResponse(null, { status: 304, headers }) : new NextResponse(new Uint8Array(cover.data), { headers })
}

export function coverErrorResponse(error: unknown) {
  if (error instanceof CoverError) return NextResponse.json({ error: error.message }, { status: error.status })
  console.error('Cover error:', error)
  return NextResponse.json({ error: 'Could not update the cover. Please try again.' }, { status: 500 })
}
