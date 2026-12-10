import { NextRequest, NextResponse } from 'next/server'
import { addCourseLesson, courseLessonErrorResponse, getCourseLessons } from '@/lib/course-lessons'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
type Context = { params: Promise<{ slug: string }> }

export async function GET(_request: NextRequest, { params }: Context) {
  try { return NextResponse.json(await getCourseLessons((await params).slug), { headers: { 'Cache-Control': 'no-store' } }) }
  catch (error) { return courseLessonErrorResponse(error) }
}

export async function POST(request: NextRequest, { params }: Context) {
  try {
    const lesson = await addCourseLesson((await params).slug, request, request.nextUrl.searchParams)
    return NextResponse.json({ lesson }, { status: 201, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) { return courseLessonErrorResponse(error) }
}
