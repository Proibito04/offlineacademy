import { NextResponse } from 'next/server'
import { getTranscriptView } from '@/lib/transcript-store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ lessonId: string }> }) {
  try {
    const { lessonId } = await params
    const transcript = await getTranscriptView(lessonId)
    if (!transcript) return NextResponse.json({ error: 'Lesson not found.' }, { status: 404 })
    return NextResponse.json(transcript, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('Transcript fetch failed:', error)
    return NextResponse.json({ error: 'Could not load the transcript.' }, { status: 500 })
  }
}
