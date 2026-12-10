import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getTranscriptView, queueLessonTranscription, transcriptionEnabled } from '@/lib/transcript-store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(_request: Request, { params }: { params: Promise<{ lessonId: string }> }) {
  try {
    const { lessonId } = await params
    const lesson = await prisma.lesson.findUnique({ where: { id: lessonId }, select: { id: true, type: true } })
    if (!lesson) return NextResponse.json({ error: 'Lesson not found.' }, { status: 404 })
    if (!['VIDEO', 'AUDIO'].includes(lesson.type)) return NextResponse.json({ error: 'Only video and audio lessons can be transcribed.' }, { status: 400 })
    if (!transcriptionEnabled()) return NextResponse.json({ error: 'Automatic transcription is not configured. Configure the Whisper service or import a transcript from your laptop.' }, { status: 503 })
    const queued = await queueLessonTranscription(lessonId, { force: true })
    if (!queued) return NextResponse.json({ error: 'The lesson changed while transcription was queued. Try again.' }, { status: 409 })
    return NextResponse.json(await getTranscriptView(lessonId), { status: 202, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('Transcript retry failed:', error)
    return NextResponse.json({ error: 'Could not queue transcription. Check the media file and service configuration.' }, { status: 500 })
  }
}
