import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { LessonMaterialError, materialErrorResponse, materialJson, pdfContentDisposition, requireVisibleLesson } from '@/lib/lesson-personal-materials'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
type Context = { params: Promise<{ lessonId: string; attachmentId: string }> }

export async function GET(request: NextRequest, { params }: Context) {
  try {
    const { lessonId, attachmentId } = await params
    await requireVisibleLesson(lessonId)
    const attachment = await prisma.lessonAttachment.findFirst({ where: { id: attachmentId, lessonId } })
    if (!attachment) throw new LessonMaterialError('PDF not found.', 404)
    return new NextResponse(new Uint8Array(attachment.data), { headers: {
      'Content-Type': 'application/pdf',
      'Content-Length': String(attachment.size),
      'Content-Disposition': pdfContentDisposition(attachment.title, request.nextUrl.searchParams.get('download') === '1'),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
    } })
  } catch (error) { return materialErrorResponse(error) }
}

export async function DELETE(_request: NextRequest, { params }: Context) {
  try {
    const { lessonId, attachmentId } = await params
    await requireVisibleLesson(lessonId)
    const result = await prisma.lessonAttachment.deleteMany({ where: { id: attachmentId, lessonId } })
    if (result.count === 0) throw new LessonMaterialError('PDF not found.', 404)
    return materialJson({ success: true })
  } catch (error) { return materialErrorResponse(error) }
}
