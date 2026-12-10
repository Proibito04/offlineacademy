import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { courseLessonErrorResponse, startCourseLessonUpload } from '@/lib/course-lessons'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
type Context = { params: Promise<{ slug: string }> }
const schema = z.object({ fileName: z.string().min(1).max(255), size: z.number().int().positive() }).strict()

export async function POST(request: NextRequest, { params }: Context) {
  try {
    const { fileName, size } = schema.parse(await request.json())
    const session = await startCourseLessonUpload((await params).slug, fileName, size)
    return NextResponse.json(session, { status: 201, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) { return courseLessonErrorResponse(error) }
}
