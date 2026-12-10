import { exercisePdf } from '@/lib/exercise-imports'
import { worksheetPageImage } from '@/lib/exercise-pdf'
import { CourseLessonError, courseLessonErrorResponse } from '@/lib/course-lessons'

export const dynamic = 'force-dynamic'
export async function GET(request: Request, { params }: { params: Promise<{ id: string, page: string }> }) {
  try {
    const { id, page } = await params
    if (!/^[1-9]\d*$/.test(page)) throw new CourseLessonError('Worksheet page not found.', 404)
    const { sourceData, pageCount } = await exercisePdf(id)
    if (Number(page) > pageCount) throw new CourseLessonError('Worksheet page not found.', 404)
    const image = await worksheetPageImage(sourceData, Number(page), request.signal)
    return new Response(new Uint8Array(image), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' } })
  } catch (error) { return courseLessonErrorResponse(error) }
}
