import { exercisePdf } from '@/lib/exercise-imports'
import { courseLessonErrorResponse } from '@/lib/course-lessons'
import { pdfContentDisposition } from '@/lib/lesson-personal-materials'

export const dynamic = 'force-dynamic'
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { sourceName, sourceData } = await exercisePdf((await params).id)
    return new Response(new Uint8Array(sourceData), { headers: {
      'Content-Type': 'application/pdf', 'Content-Length': String(sourceData.length), 'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': pdfContentDisposition(sourceName, false), 'Cache-Control': 'private, no-store',
    } })
  } catch (error) { return courseLessonErrorResponse(error) }
}
