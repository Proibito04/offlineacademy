import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { GET } from '@/app/api/progress/route'

interface ContinueResponse {
  items: Array<{
    lesson: { id: string }
    course: { id: string; slug: string }
    progress: { position: number; lastWatched: string }
  }>
}

// Run against a fresh, disposable database after prisma db push.
async function createCourse(slug: string, count = 2, hidden = false) {
  return prisma.course.create({
    data: {
      name: slug, slug, path: `/test/${slug}`, hidden,
      modules: { create: {
        name: 'Module', slug: 'module',
        lessons: { create: Array.from({ length: count }, (_, order) => ({
          title: `Lesson ${order}`, slug: `lesson-${order}`, order,
          filePath: `${slug}/${order}.mp4`, fileName: `${order}.mp4`, mimeType: 'video/mp4',
        })) },
      } },
    },
    include: { modules: { include: { lessons: { orderBy: { order: 'asc' } } } } },
  })
}

async function list() {
  const response = await GET(new NextRequest('http://localhost/api/progress?type=continue'))
  assert.equal(response.status, 200)
  return response.json() as Promise<ContinueResponse>
}

async function main() {
  assert.equal(await prisma.course.count(), 0, 'Use an empty, disposable database.')
  assert.deepEqual((await list()).items, [])

  const first = await createCourse('first', 24)
  const second = await createCourse('second')
  const hidden = await createCourse('hidden', 1, true)
  const completed = await createCourse('completed', 1)
  const otherUser = await createCourse('other-user', 1)
  await createCourse('unstarted')

  const firstLessons = first.modules[0].lessons
  const secondLessons = second.modules[0].lessons
  await prisma.progress.createMany({ data: [
    // A single course must not crowd older courses out of the result.
    ...firstLessons.map((lesson, index) => ({
      courseId: first.id, moduleId: lesson.moduleId, lessonId: lesson.id,
      position: index + 1, lastWatched: new Date(Date.UTC(2026, 10, 3, 0, index)),
    })),
    {
      courseId: second.id, moduleId: secondLessons[0].moduleId, lessonId: secondLessons[0].id,
      position: 45, lastWatched: new Date('2026-11-02T12:00:00Z'),
    },
    {
      courseId: second.id, moduleId: secondLessons[1].moduleId, lessonId: secondLessons[1].id,
      completed: true, lastWatched: new Date('2026-11-04T12:00:00Z'),
    },
    {
      courseId: hidden.id, moduleId: hidden.modules[0].id, lessonId: hidden.modules[0].lessons[0].id,
    },
    {
      courseId: completed.id, moduleId: completed.modules[0].id, lessonId: completed.modules[0].lessons[0].id,
      completed: true,
    },
    {
      courseId: otherUser.id, moduleId: otherUser.modules[0].id, lessonId: otherUser.modules[0].lessons[0].id,
      userId: 'another-user',
    },
    // Summary rows do not represent resumable lessons.
    { courseId: first.id },
  ] })

  let items = (await list()).items
  assert.deepEqual(items.map(item => item.course.slug), ['first', 'second'])
  assert.equal(items[0].lesson.id, firstLessons[23].id, 'Resume the latest unfinished lesson per course')
  assert.equal(items[0].progress.position, 24, 'Keep the saved playback position')
  assert.equal(items[1].lesson.id, secondLessons[0].id, 'A newer completed lesson must not replace an unfinished lesson')
  assert.equal(items[1].progress.position, 45)

  // Every resumable course remains available, including beyond the old limit of 20.
  for (let index = 0; index < 21; index++) {
    const course = await createCourse(`extra-${index}`, 1)
    const lesson = course.modules[0].lessons[0]
    await prisma.progress.create({ data: {
      courseId: course.id, moduleId: lesson.moduleId, lessonId: lesson.id,
      lastWatched: new Date(Date.UTC(2026, 10, 1, 0, index)),
    } })
  }

  items = (await list()).items
  assert.equal(items.length, 23, 'Show one resume point for every course with unfinished lesson progress')
  assert.equal(new Set(items.map(item => item.course.id)).size, items.length, 'Never repeat a course')
  const timestamps = items.map(item => Date.parse(item.progress.lastWatched))
  assert.deepEqual(timestamps, [...timestamps].sort((a, b) => b - a), 'Show the most recently watched courses first')

  console.log('Continue Watching verification passed: one lesson per course, saved positions, recency, exclusions and more than 20 courses.')
}

main().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => prisma.$disconnect())
