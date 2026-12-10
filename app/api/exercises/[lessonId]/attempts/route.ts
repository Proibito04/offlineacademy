import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { startAttempt } from '@/lib/exercise-attempts'
import { exerciseBody, exerciseResponse } from '@/lib/exercise-http'

export function POST(request: NextRequest, { params }: { params: { lessonId: string } }) {
  return exerciseResponse(async () => {
    const body = await exerciseBody(request, { optional: true })
    const options = z.object({ latest: z.boolean() }).optional().parse(body)
    return startAttempt(params.lessonId, options?.latest)
  })
}
