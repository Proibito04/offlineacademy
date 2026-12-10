import { NextRequest, NextResponse } from 'next/server'
import { canPreviewCourseFile } from '@/lib/course-file-types'
import { LessonMaterialError, fileContentDisposition, materialErrorResponse, materialJson } from '@/lib/lesson-personal-materials'
import { prisma } from '@/lib/prisma'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
type Context = { params: Promise<{ slug: string; fileId: string }> }

export async function GET(request: NextRequest, { params }: Context) {
  try {
    const { slug, fileId } = await params
    const file = await prisma.courseFile.findUnique({
      where: { id: fileId, course: { slug, hidden: false } },
      select: { title: true, mimeType: true, size: true, data: true },
    })
    if (!file) throw new LessonMaterialError('File not found in this course.', 404)
    const download = request.nextUrl.searchParams.get('download') === '1' || !canPreviewCourseFile(file.mimeType)
    return new NextResponse(new Uint8Array(file.data), { headers: {
      'Content-Type': file.mimeType,
      'Content-Length': String(file.size),
      'Content-Disposition': fileContentDisposition(file.title, download),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
    } })
  } catch (error) {
    return materialErrorResponse(error)
  }
}

export async function DELETE(_request: NextRequest, { params }: Context) {
  try {
    const { slug, fileId } = await params
    const result = await prisma.courseFile.deleteMany({ where: { id: fileId, course: { slug, hidden: false } } })
    if (!result.count) throw new LessonMaterialError('File not found in this course.', 404)
    return materialJson({ success: true })
  } catch (error) {
    return materialErrorResponse(error)
  }
}
