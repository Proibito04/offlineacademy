import { NextResponse } from 'next/server'
import { getAudioEnhancementView, queueAudioEnhancement } from '@/lib/audio-enhancement-store'
import { audioErrorResponse } from '@/lib/audio-enhancement-response'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
type Context = { params: Promise<{ lessonId: string }> }

export async function GET(_request: Request, { params }: Context) {
  try {
    return NextResponse.json(await getAudioEnhancementView((await params).lessonId), { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) { return audioErrorResponse(error) }
}

export async function POST(_request: Request, { params }: Context) {
  try {
    const { lessonId } = await params
    await queueAudioEnhancement(lessonId)
    const view = await getAudioEnhancementView(lessonId)
    return NextResponse.json(view, { status: view.status === 'ready' ? 200 : 202, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) { return audioErrorResponse(error) }
}
