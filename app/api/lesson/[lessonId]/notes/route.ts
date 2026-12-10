import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { materialErrorResponse, materialJson, readLessonNote, requireVisibleLesson } from '@/lib/lesson-personal-materials'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
type Context = { params: Promise<{ lessonId: string }> }

export async function GET(_request: NextRequest, { params }: Context) {
  try {
    const { lessonId } = await params
    await requireVisibleLesson(lessonId)
    const note = await prisma.lessonNote.findUnique({ where: { lessonId }, select: { content: true, updatedAt: true } })
    return materialJson(note || { content: '' })
  } catch (error) { return materialErrorResponse(error) }
}

export async function PUT(request: NextRequest, { params }: Context) {
  try {
    const { lessonId } = await params
    await requireVisibleLesson(lessonId)
    const content = await readLessonNote(request)
    const note = await prisma.lessonNote.upsert({
      where: { lessonId }, create: { lessonId, content }, update: { content },
      select: { content: true, updatedAt: true },
    })
    return materialJson(note)
  } catch (error) { return materialErrorResponse(error) }
}
