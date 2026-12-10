import { exerciseOverview } from '@/lib/exercise-attempts'
import { exerciseResponse } from '@/lib/exercise-http'

export const dynamic = 'force-dynamic'
export function GET(_: Request, { params }: { params: { lessonId: string } }) {
  return exerciseResponse(() => exerciseOverview(params.lessonId))
}
