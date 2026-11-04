import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { z } from 'zod'

export const dynamic = 'force-dynamic'

const visible = { lesson: { module: { course: { hidden: false } } } }
const headers = { 'Cache-Control': 'no-store' }
const readRequest = z.union([
  z.object({ ids: z.array(z.string().min(1).max(100)).min(1).max(100) }).strict(),
  z.object({ through: z.string().datetime() }).strict(),
])

export async function GET(request: NextRequest) {
  try {
    const before = request.nextUrl.searchParams.get('before')
    const asOf = new Date()
    const cursor = before ? await prisma.lessonNotification.findUnique({ where: { id: before } }) : null
    if (before && !cursor) return NextResponse.json({ error: 'Notification not found. Refresh the list.' }, { status: 400, headers })

    const [notifications, unreadCount] = await prisma.$transaction([
      prisma.lessonNotification.findMany({
        where: {
          ...visible,
          ...(cursor ? { OR: [
            { createdAt: { lt: cursor.createdAt } },
            { createdAt: cursor.createdAt, id: { lt: cursor.id } },
          ] } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 21,
        include: { lesson: { select: {
          id: true, title: true,
          module: { select: { name: true, course: { select: { name: true, displayName: true, slug: true } } } },
        } } },
      }),
      prisma.lessonNotification.count({ where: { ...visible, readAt: null } }),
    ])
    return NextResponse.json({
      notifications: notifications.slice(0, 20),
      unreadCount,
      hasMore: notifications.length > 20,
      asOf: asOf.toISOString(),
    }, { headers })
  } catch (error) {
    console.error('Failed to load notifications:', error)
    return NextResponse.json({ error: 'Could not load notifications.' }, { status: 500, headers })
  }
}

export async function PATCH(request: NextRequest) {
  const body = readRequest.safeParse(await request.json().catch(() => null))
  if (!body.success) return NextResponse.json({ error: 'Provide notification IDs or a valid date.' }, { status: 400, headers })
  try {
    const now = new Date()
    const filter = 'ids' in body.data
      ? { id: { in: body.data.ids } }
      : { createdAt: { lte: new Date(Math.min(Date.parse(body.data.through), now.getTime())) } }
    await prisma.lessonNotification.updateMany({
      where: { ...visible, ...filter, readAt: null },
      data: { readAt: now },
    })
    return NextResponse.json({ success: true }, { headers })
  } catch (error) {
    console.error('Failed to mark notifications read:', error)
    return NextResponse.json({ error: 'Could not mark notifications as read.' }, { status: 500, headers })
  }
}
