import { retryExerciseImport } from '@/lib/exercise-imports'
import { courseLessonErrorResponse } from '@/lib/course-lessons'
import { materialJson } from '@/lib/lesson-personal-materials'
import { checkExerciseOrigin } from '@/lib/exercise-http'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    checkExerciseOrigin(request)
    await retryExerciseImport((await params).id)
    return materialJson({ success: true })
  } catch (error) { return courseLessonErrorResponse(error) }
}
