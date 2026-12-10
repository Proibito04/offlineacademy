import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { getAttempt, gradeAttempt, saveAnswers, submitAttempt } from '@/lib/exercise-attempts'
import { answerPayload, exerciseBody, exerciseResponse } from '@/lib/exercise-http'

export const dynamic = 'force-dynamic'
type Context = { params: { lessonId: string; id: string } }
export function GET(_: Request, { params }: Context) {
  return exerciseResponse(() => getAttempt(params.lessonId, params.id))
}
export function PATCH(request: NextRequest, { params }: Context) {
  return exerciseResponse(async () => {
    const { revision, answers } = answerPayload.parse(await exerciseBody(request))
    return saveAnswers(params.lessonId, params.id, revision, answers)
  })
}
export function POST(request: NextRequest, { params }: Context) {
  return exerciseResponse(async () => {
    const body = z.discriminatedUnion('action', [
      answerPayload.extend({ action: z.literal('submit') }), z.object({ action: z.literal('retry') }),
    ]).parse(await exerciseBody(request))
    return body.action === 'submit'
      ? submitAttempt(params.lessonId, params.id, body.revision, body.answers)
      : gradeAttempt(params.lessonId, params.id)
  })
}
