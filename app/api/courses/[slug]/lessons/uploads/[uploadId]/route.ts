import { NextRequest, NextResponse } from 'next/server'
import { courseLessonErrorResponse } from '@/lib/course-lessons'
import { appendLessonUploadChunk, cancelLessonUploadSession } from '@/lib/lesson-upload-sessions'
import { LessonUploadError } from '@/lib/lesson-upload-storage'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
type Context = { params: Promise<{ slug: string; uploadId: string }> }

export async function PUT(request: NextRequest, { params }: Context) {
  try {
    const { slug, uploadId } = await params
    const offset = request.nextUrl.searchParams.get('offset') || ''
    if (!/^\d+$/.test(offset)) throw new LessonUploadError('Invalid upload position.', 400)
    const result = await appendLessonUploadChunk(slug, uploadId, Number(offset), request)
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) { return courseLessonErrorResponse(error) }
}

export async function DELETE(_request: NextRequest, { params }: Context) {
  try {
    const { slug, uploadId } = await params
    await cancelLessonUploadSession(slug, uploadId)
    return new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) { return courseLessonErrorResponse(error) }
}
