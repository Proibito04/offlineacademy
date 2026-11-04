import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { CoverError, coverErrorResponse, coverImageResponse, coverVersion, readUploadedCover } from '@/lib/cover-storage'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
type Context = { params: Promise<{ lessonId: string }> }

export async function GET(request: NextRequest, { params }: Context) {
  try {
    const { lessonId } = await params
    const lesson = await prisma.lesson.findFirst({ where: { id: lessonId, module: { course: { hidden: false } } }, select: { cover: true } })
    return coverImageResponse(request, lesson?.cover)
  } catch (error) { return coverErrorResponse(error) }
}

export async function POST(request: NextRequest, { params }: Context) {
  try {
    const { lessonId } = await params
    const lesson = await prisma.lesson.findFirst({ where: { id: lessonId, module: { course: { hidden: false } } }, select: { id: true } })
    if (!lesson) throw new CoverError('Lesson not found.', 404)
    if (!request.headers.get('content-type')?.startsWith('multipart/form-data')) throw new CoverError('Choose an image or a video frame.', 415)
    const data = await readUploadedCover(request)
    const contentType = 'image/webp'
    const thumbnail = `/api/lesson/${encodeURIComponent(lessonId)}/cover?v=${coverVersion(data)}`
    await prisma.$transaction([
      prisma.lessonCover.upsert({ where: { lessonId }, create: { lessonId, data, contentType }, update: { data, contentType } }),
      prisma.lesson.update({ where: { id: lessonId }, data: { thumbnail } }),
    ])
    return NextResponse.json({ thumbnail }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) { return coverErrorResponse(error) }
}

export async function DELETE(_request: NextRequest, { params }: Context) {
  try {
    const { lessonId } = await params
    const lesson = await prisma.lesson.findFirst({ where: { id: lessonId, module: { course: { hidden: false } } }, select: { id: true } })
    if (!lesson) throw new CoverError('Lesson not found.', 404)
    await prisma.$transaction([
      prisma.lessonCover.deleteMany({ where: { lessonId } }),
      prisma.lesson.update({ where: { id: lessonId }, data: { thumbnail: null } }),
    ])
    return NextResponse.json({ thumbnail: null }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) { return coverErrorResponse(error) }
}
