import { NextRequest } from 'next/server'
import { cancelExerciseImport, enqueueExerciseImport, listExerciseImports, visibleImportCourse } from '@/lib/exercise-imports'
import { courseLessonErrorResponse } from '@/lib/course-lessons'
import { materialJson } from '@/lib/lesson-personal-materials'
import { checkExerciseOrigin } from '@/lib/exercise-http'

export const dynamic = 'force-dynamic'
type Context = { params: Promise<{ slug: string }> }
export async function GET(_request: NextRequest, { params }: Context) {
  try {
    const course = await visibleImportCourse((await params).slug)
    return materialJson({ jobs: await listExerciseImports(course.id) })
  } catch (error) { return courseLessonErrorResponse(error) }
}
export async function POST(request: NextRequest, { params }: Context) {
  try {
    checkExerciseOrigin(request)
    return materialJson({ job: await enqueueExerciseImport((await params).slug, request) }, 202)
  } catch (error) { return courseLessonErrorResponse(error) }
}

export async function DELETE(request: NextRequest, { params }: Context) {
  try {
    checkExerciseOrigin(request)
    return materialJson({ job: await cancelExerciseImport((await params).slug, request.nextUrl.searchParams) })
  } catch (error) { return courseLessonErrorResponse(error) }
}
