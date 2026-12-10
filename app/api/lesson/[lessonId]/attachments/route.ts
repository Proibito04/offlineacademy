import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { listLessonCourseFiles } from '@/lib/course-files'
import { attachmentMetadataSelect, materialErrorResponse, materialJson, readLessonPdf, requireVisibleLesson } from '@/lib/lesson-personal-materials'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
type Context = { params: Promise<{ lessonId: string }> }

export async function GET(_request: NextRequest, { params }: Context) {
  try {
    const { lessonId } = await params
    const courseId = await requireVisibleLesson(lessonId)
    const [items, courseFiles] = await Promise.all([
      prisma.lessonAttachment.findMany({
        where: { lessonId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: attachmentMetadataSelect,
      }),
      listLessonCourseFiles(courseId, lessonId),
    ])
    return materialJson(courseFiles.length ? { items, courseFiles } : { items })
  } catch (error) { return materialErrorResponse(error) }
}

export async function POST(request: NextRequest, { params }: Context) {
  try {
    const { lessonId } = await params
    await requireVisibleLesson(lessonId)
    const file = await readLessonPdf(request)
    const attachment = await prisma.lessonAttachment.create({ data: { lessonId, ...file }, select: attachmentMetadataSelect })
    return materialJson({ attachment }, 201)
  } catch (error) { return materialErrorResponse(error) }
}
