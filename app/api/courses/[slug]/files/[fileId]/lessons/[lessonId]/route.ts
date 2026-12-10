import type { NextRequest } from 'next/server'
import { setCourseFileLessonLink } from '@/lib/course-files'
import { materialErrorResponse, materialJson } from '@/lib/lesson-personal-materials'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
type Context = { params: Promise<{ slug: string; fileId: string; lessonId: string }> }

async function updateLink(context: Context, linked: boolean) {
  try {
    const { slug, fileId, lessonId } = await context.params
    await setCourseFileLessonLink(slug, fileId, lessonId, linked)
    return materialJson({ success: true })
  } catch (error) {
    return materialErrorResponse(error)
  }
}

export function PUT(_request: NextRequest, context: Context) {
  return updateLink(context, true)
}

export function DELETE(_request: NextRequest, context: Context) {
  return updateLink(context, false)
}
