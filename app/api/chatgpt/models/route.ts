import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { ChatGPTError } from '@/lib/chatgpt-connection'
import { exerciseModelCatalog, saveExerciseModel } from '@/lib/exercise-ai'
import { readLimitedMaterialBody } from '@/lib/lesson-personal-materials'
import { checkExerciseOrigin } from '@/lib/exercise-http'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const preference = z.object({ clientId: z.string().min(1).max(256), model: z.string().min(1).max(256).nullable() }).strict()

function modelError(error: unknown) {
  if (error instanceof Error && 'status' in error && typeof error.status === 'number') {
    return NextResponse.json({ error: error.message }, { status: error.status, headers })
  }
  return NextResponse.json({ error: 'Could not load ChatGPT exercise models. Check the connection and try again.' }, { status: 503, headers })
}

export async function GET() {
  try { return NextResponse.json(await exerciseModelCatalog(), { headers }) }
  catch (error) { return modelError(error) }
}

export async function PUT(request: NextRequest) {
  try {
    checkExerciseOrigin(request)
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') throw new ChatGPTError('Send a model selection as JSON.', 415)
    const body = await readLimitedMaterialBody(request, 4096, 'The model selection is too large.')
    const selection = preference.safeParse(await new Response(new Uint8Array(body)).json().catch(() => null))
    if (!selection.success) throw new ChatGPTError('Choose an exercise model from the list.')
    return NextResponse.json(await saveExerciseModel(selection.data.clientId, selection.data.model), { headers })
  } catch (error) { return modelError(error) }
}
