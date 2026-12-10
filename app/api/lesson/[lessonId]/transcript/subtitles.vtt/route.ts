import { NextResponse } from 'next/server'
import { getTranscriptView } from '@/lib/transcript-store'
import { transcriptToVtt } from '@/lib/transcript-format'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ lessonId: string }> }) {
  try {
    const { lessonId } = await params
    const transcript = await getTranscriptView(lessonId)
    if (!transcript || !transcript.subtitleUrl || transcript.stale || !transcript.segments.length) {
      return NextResponse.json({ error: 'Subtitles are not available yet.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
    }
    return new Response(transcriptToVtt(transcript.segments), {
      headers: { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    })
  } catch (error) {
    console.error('Transcript subtitle fetch failed:', error)
    return NextResponse.json({ error: 'Could not load subtitles.' }, { status: 500 })
  }
}
