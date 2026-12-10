import { NextRequest, NextResponse } from 'next/server'
import { CourseLessonError, courseLessonErrorResponse, editCourseLesson, removeCourseLesson } from '@/lib/course-lessons'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
type Context = { params: Promise<{ slug: string; lessonId: string }> }

export async function PATCH(request: NextRequest, { params }: Context) {
  try {
    const { slug, lessonId } = await params
    const body = await request.json().catch(() => { throw new CourseLessonError('Invalid lesson details.') })
    return NextResponse.json({ lesson: await editCourseLesson(slug, lessonId, body) }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) { return courseLessonErrorResponse(error) }
}

export async function DELETE(_request: NextRequest, { params }: Context) {
  try {
    const { slug, lessonId } = await params
    await removeCourseLesson(slug, lessonId)
    return NextResponse.json({ success: true }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) { return courseLessonErrorResponse(error) }
}
