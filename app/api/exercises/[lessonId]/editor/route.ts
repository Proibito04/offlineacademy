import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { editExercise, exerciseEditor } from '@/lib/exercise-attempts'
import { exerciseBody, exerciseResponse } from '@/lib/exercise-http'
import { exerciseDefinitionSchema } from '@/lib/exercise-types'

export const dynamic = 'force-dynamic'
type Context = { params: { lessonId: string } }
export function GET(_: Request, { params }: Context) {
  return exerciseResponse(() => exerciseEditor(params.lessonId))
}
export function PUT(request: NextRequest, { params }: Context) {
  return exerciseResponse(async () => {
    const { version, definition } = z.object({ version: z.number().int().positive(), definition: exerciseDefinitionSchema }).parse(await exerciseBody(request))
    return editExercise(params.lessonId, version, definition)
  })
}
