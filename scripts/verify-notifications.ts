import assert from 'node:assert/strict'
import { cp, mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { scanCoursesDirectory } from '@/lib/scanner'
import { GET, PATCH } from '@/app/api/notifications/route'
import { POST as startScan } from '@/app/api/scan/route'
import { runMediaProcess } from '@/lib/media-process'

const request = (body?: unknown, before?: string) => new NextRequest(`http://localhost/api/notifications${before ? `?before=${before}` : ''}`, body === undefined ? {} : {
  method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const list = async (before?: string) => {
  const response = await GET(request(undefined, before))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  return response.json()
}

async function main() {
  assert.equal(await prisma.course.count(), 0, 'Use an empty, disposable database.')
  const root = await mkdtemp(join(tmpdir(), 'offlineacademy-notifications-'))
  const originalRoot = process.env.COURSES_ROOT
  try {
    process.env.COURSES_ROOT = root
    const directory = join(root, 'Notification Course', '01 - Lessons')
    await mkdir(directory, { recursive: true })
    const fixture = join(directory, '01 - Introduction.mp4')
    await runMediaProcess(process.env.FFMPEG_PATH || 'ffmpeg', [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
      '-i', 'color=c=blue:s=128x72:r=10', '-t', '1', '-c:v', 'mpeg4', fixture,
    ])
    const activeScan = startScan(new NextRequest('http://localhost/api/scan', { method: 'POST' }))
    assert.equal((await startScan(new NextRequest('http://localhost/api/scan', { method: 'POST' }))).status, 409, 'Overlapping scans must be rejected')
    assert.deepEqual((await (await activeScan).json()).errors, [])
    const course = await prisma.course.findFirstOrThrow()
    const lesson = await prisma.lesson.findFirstOrThrow()
    await prisma.progress.create({ data: { courseId: course.id, moduleId: lesson.moduleId, lessonId: lesson.id, completed: true, position: 42 } })

    // Simulate an existing installation with lessons imported before notifications.
    await prisma.lessonNotification.deleteMany()
    await scanCoursesDirectory()
    assert.equal((await list()).unreadCount, 0, 'Existing lessons must not be backfilled')

    await cp(fixture, join(directory, '02 - New lesson.mp4'))
    const scan = await scanCoursesDirectory()
    assert.deepEqual(scan.errors, [])
    assert.equal(scan.lessonsCreated, 1)
    const first = await list()
    assert.equal(first.notifications.length, 1)
    assert.equal(first.unreadCount, 1)
    assert.equal(first.notifications[0].lesson.module.course.slug, course.slug)
    await scanCoursesDirectory()
    assert.equal(await prisma.lessonNotification.count(), 1, 'Rescans must not duplicate notifications')
    assert.equal((await prisma.progress.findFirstOrThrow()).position, 42)
    assert.equal((await prisma.progress.findFirstOrThrow()).completed, true)

    const id = first.notifications[0].id
    assert.equal((await PATCH(request({ ids: [id] }))).status, 200)
    await scanCoursesDirectory()
    assert.equal((await list()).unreadCount, 0, 'Read status must survive rescans')
    assert.equal((await PATCH(request({}))).status, 400)
    assert.equal((await PATCH(request({ ids: [] }))).status, 400)
    assert.equal((await PATCH(request({ through: 'invalid' }))).status, 400)
    assert.equal((await GET(request(undefined, 'missing'))).status, 400)

    const snapshot = await list()
    const addedAt = new Date(Date.parse(snapshot.asOf) + 1000)
    for (let index = 0; index < 23; index++) {
      await prisma.lesson.create({ data: {
        moduleId: lesson.moduleId, title: `New lesson ${index}`, slug: `extra-${index}`,
        filePath: `extra-${index}.mp4`, fileName: `extra-${index}.mp4`, mimeType: 'video/mp4',
        notification: { create: { createdAt: addedAt } },
      } })
    }
    assert.equal((await PATCH(request({ through: snapshot.asOf }))).status, 200)
    assert.equal((await list()).unreadCount, 23, 'Mark all read must not consume lessons arriving after the displayed snapshot')
    const page1 = await list()
    assert.equal(page1.notifications.length, 20)
    assert.equal(page1.hasMore, true)
    const page2 = await list(page1.notifications[19].id)
    assert.equal(page2.notifications.length, 4)
    assert.equal(page2.hasMore, false)
    assert.equal(new Set([...page1.notifications, ...page2.notifications].map(item => item.id)).size, 24, 'Pagination must not repeat or skip tied timestamps')

    await prisma.course.update({ where: { id: course.id }, data: { hidden: true } })
    assert.equal((await list()).notifications.length, 0)
    assert.equal((await list()).unreadCount, 0)
    await prisma.course.delete({ where: { id: course.id } })
    assert.equal(await prisma.lessonNotification.count(), 0, 'Deleted lessons must remove their notifications')
    console.log('Notification verification passed: discovery, no backfill, deduplication, progress preservation, read state, pagination, hidden courses and cleanup.')
  } finally {
    if (originalRoot === undefined) delete process.env.COURSES_ROOT
    else process.env.COURSES_ROOT = originalRoot
    await rm(root, { recursive: true, force: true })
    await prisma.$disconnect()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
