import { NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { setCourseTranscriptionLanguage } from '@/lib/transcript-store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const settingsSchema = z.object({ language: z.enum(['auto', 'en', 'fr', 'it']) })
type Context = { params: Promise<{ slug: string }> }

export async function GET(_request: Request, { params }: Context) {
  try {
    const { slug } = await params
    const course = await prisma.course.findFirst({ where: { slug, hidden: false }, select: { transcriptionLanguage: true } })
    if (!course) return NextResponse.json({ error: 'Course not found.' }, { status: 404 })
    return NextResponse.json({ language: course.transcriptionLanguage }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('Transcription settings fetch failed:', error)
    return NextResponse.json({ error: 'Could not load transcription settings.' }, { status: 500 })
  }
}

export async function PATCH(request: Request, { params }: Context) {
  const parsed = settingsSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Choose Auto, English, French, or Italian.' }, { status: 400 })
  try {
    const { slug } = await params
    const course = await prisma.course.findFirst({ where: { slug, hidden: false }, select: { id: true } })
    if (!course) return NextResponse.json({ error: 'Course not found.' }, { status: 404 })
    const result = await setCourseTranscriptionLanguage(course.id, parsed.data.language)
    return NextResponse.json({ language: parsed.data.language, ...result }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('Transcription settings update failed:', error)
    return NextResponse.json({ error: 'Could not save transcription settings.' }, { status: 500 })
  }
}
