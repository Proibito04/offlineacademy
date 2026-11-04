import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { coverErrorResponse, coverImageResponse } from '@/lib/cover-storage'
import { getCourseDisplayName } from '@/lib/course-display'
import { generateLessonThumbnailSvg } from '@/lib/lesson-thumbnail'
import { courseThumbnailBackground } from '@/lib/lesson-thumbnail-server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Automatic thumbnails stay separate from custom covers, so changing a course cover
// updates its lessons and resetting a lesson never replaces the user's chosen image.
export async function GET(request: NextRequest, { params }: { params: Promise<{ lessonId: string }> }) {
  try {
    const { lessonId } = await params
    const lesson = await prisma.lesson.findFirst({
      where: { id: lessonId, module: { course: { hidden: false } } },
      select: {
        order: true, type: true,
        module: { select: { course: { select: {
          name: true, displayName: true, slug: true, thumbnail: true,
          cover: { select: { data: true, contentType: true } },
        } } } },
      },
    })
    if (!lesson) return coverImageResponse(request, null)
    const course = lesson.module.course
    const background = await courseThumbnailBackground(course)
    const data = Buffer.from(generateLessonThumbnailSvg({ courseTitle: getCourseDisplayName(course), order: lesson.order, type: lesson.type, background }))
    const response = coverImageResponse(request, { data, contentType: 'image/svg+xml' })
    response.headers.set('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox")
    return response
  } catch (error) { return coverErrorResponse(error) }
}
