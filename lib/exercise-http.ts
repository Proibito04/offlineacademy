import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { ExerciseError } from '@/lib/exercise-grading'
import { readLimitedMaterialBody } from '@/lib/lesson-personal-materials'

export function checkExerciseOrigin(request: Request) {
  const origin = request.headers.get('origin')
  const host = request.headers.get('host') ?? new URL(request.url).host
  if (request.headers.get('sec-fetch-site') === 'cross-site' || (origin && origin !== 'http://' + host && origin !== 'https://' + host)) {
    throw new ExerciseError('Open this action in OfflineAcademy.', 403)
  }
}

export async function exerciseBody(request: NextRequest, { optional = false } = {}) {
  checkExerciseOrigin(request)
  const data = request.body && await readLimitedMaterialBody(request, 5 * 1024 * 1024, 'The exercise is too large to save.')
  // The HTTP adapter can expose a body stream even for a zero-byte POST.
  if (!data?.length && optional) return undefined
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new ExerciseError('The exercise request could not be read. Reload the page and try again.', 415)
  }
  if (!data?.length) throw new ExerciseError('The exercise request is empty.')
  try { return JSON.parse(data.toString('utf8')) as unknown }
  catch { throw new ExerciseError('The request could not be read.') }
}

export const answerPayload = z.object({
  revision: z.number().int().nonnegative(),
  answers: z.record(z.union([z.string().max(20_000), z.array(z.string().max(4_000)).max(100)])),
})

export async function exerciseResponse(work: () => Promise<unknown>) {
  const headers = { 'Cache-Control': 'private, no-store' }
  try { return NextResponse.json(await work(), { headers }) }
  catch (error) {
    if (error instanceof z.ZodError) {
      const first = error.issues[0]
      return NextResponse.json({ error: [first?.path.join('.'), first?.message].filter(Boolean).join(' — ') }, { status: 400, headers })
    }
    const status = (error as { status?: number })?.status
    if (error instanceof Error && status && status >= 400 && status < 600) {
      return NextResponse.json({ error: error.message }, { status, headers })
    }
    console.error('Exercise request failed', error instanceof Error ? error.name : 'Unknown error')
    return NextResponse.json({ error: 'Could not load or save the exercise. Try again.' }, { status: 500, headers })
  }
}
