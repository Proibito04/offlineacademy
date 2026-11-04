import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { CoverError, coverErrorResponse, coverImageResponse, coverVersion, readCoverBody, readUploadedCover } from '@/lib/cover-storage'
import { courseCoverApiPath, generateCourseCoverSvg } from '@/lib/course-cover'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const generatedCoverSchema = z.object({
  action: z.literal('generate'),
  title: z.string().trim().min(1).max(200),
  style: z.enum(['connections', 'orbit', 'landscape', 'waves']),
  palette: z.enum(['emerald', 'ocean', 'violet', 'sunset', 'rose']),
  seed: z.number().int().min(0).max(2147483647),
  showTitle: z.boolean(),
})

type Context = { params: Promise<{ slug: string }> }

export async function GET(request: NextRequest, { params }: Context) {
  try {
    const { slug } = await params
    const course = await prisma.course.findFirst({
      where: { slug, hidden: false },
      select: { cover: true },
    })
    return coverImageResponse(request, course?.cover)
  } catch (error) {
    return coverErrorResponse(error)
  }
}

export async function POST(request: NextRequest, { params }: Context) {
  try {
    const { slug } = await params
    const course = await prisma.course.findFirst({ where: { slug, hidden: false }, select: { id: true } })
    if (!course) throw new CoverError('Course not found.', 404)

    const requestType = request.headers.get('content-type') || ''
    let data: Buffer
    let contentType: string
    if (requestType.startsWith('multipart/form-data')) {
      data = await readUploadedCover(request)
      contentType = 'image/webp'
    } else if (requestType.startsWith('application/json')) {
      const body = await readCoverBody(request, 16 * 1024)
      let json: unknown
      try { json = JSON.parse(body.toString('utf8')) } catch { throw new CoverError('Invalid cover settings.', 400) }
      const parsed = generatedCoverSchema.safeParse(json)
      if (!parsed.success) throw new CoverError('Invalid cover settings.', 400)
      data = Buffer.from(generateCourseCoverSvg(parsed.data.title, parsed.data))
      contentType = 'image/svg+xml'
    } else {
      throw new CoverError('Upload an image or choose a generated cover.', 415)
    }

    const version = coverVersion(data)
    const thumbnail = `${courseCoverApiPath(slug)}?v=${version}`
    await prisma.$transaction([
      prisma.courseCover.upsert({
        where: { courseId: course.id },
        create: { courseId: course.id, data, contentType },
        update: { data, contentType },
      }),
      prisma.course.update({ where: { id: course.id }, data: { thumbnail } }),
    ])
    return NextResponse.json({ thumbnail }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return coverErrorResponse(error)
  }
}

export async function DELETE(_request: NextRequest, { params }: Context) {
  try {
    const { slug } = await params
    const course = await prisma.course.findFirst({ where: { slug, hidden: false }, select: { id: true, slug: true, thumbnail: true } })
    if (!course) throw new CoverError('Course not found.', 404)
    await prisma.$transaction([
      prisma.courseCover.deleteMany({ where: { courseId: course.id } }),
      prisma.course.update({ where: { id: course.id }, data: { thumbnail: null } }),
    ])
    return NextResponse.json({ thumbnail: null }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return coverErrorResponse(error)
  }
}
