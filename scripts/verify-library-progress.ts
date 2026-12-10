import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { GET as getCourses } from '@/app/api/courses/route'
import { POST as saveProgress } from '@/app/api/progress/route'
import { POST as submitQuiz } from '@/app/api/quiz/attempt/route'
import { markCompleteFn, saveProgressFn } from '@/lib/watch-progress'

interface LibraryResponse {
  courses: Array<{
    id: string
    slug: string
    progress: { completedLessons: number; totalLessons: number; percentage: number; lastWatched: string | null }
  }>
  pagination: { total: number }
}

// Run against a fresh, disposable database after prisma db push.
async function createCourse(slug: string, lessonCounts: number[], favorited = false) {
  return prisma.course.create({
    data: {
      name: slug, slug, path: `/test/${slug}`, favorited,
      modules: { create: lessonCounts.map((count, index) => ({
        name: `Module ${index}`, slug: `module-${index}`, order: index,
        lessons: { create: Array.from({ length: count }, (_, order) => ({
          title: `Lesson ${order}`, slug: `lesson-${order}`, order,
          filePath: `${slug}/${index}/${order}.mp4`, fileName: `${order}.mp4`, mimeType: 'video/mp4',
        })) },
      })) },
    },
    include: { modules: { include: { lessons: { orderBy: { order: 'asc' } } }, orderBy: { order: 'asc' } } },
  })
}

async function list(params = '') {
  const query = new URLSearchParams(params)
  if (!query.has('limit')) query.set('limit', '100')
  const response = await getCourses(new NextRequest(`http://localhost/api/courses?${query}`))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  return response.json() as Promise<LibraryResponse>
}

const slugs = (data: { courses: Array<{ slug: string }> }) => data.courses.map(course => course.slug).sort()

async function main() {
  assert.equal(await prisma.course.count(), 0, 'Use an empty, disposable database.')
  const partial = await createCourse('partial', [2, 2])
  const finished = await createCourse('finished', [2])
  const started = await createCourse('started', [2])
  const unstarted = await createCourse('unstarted', [2])
  await createCourse('empty', [])
  const pinned = await createCourse('pinned', [2], true)
  const quiz = await createCourse('quiz', [1])
  const hidden = await createCourse('hidden', [1])
  await prisma.course.update({ where: { id: hidden.id }, data: { hidden: true } })

  const partialLessons = partial.modules.flatMap(module => module.lessons)
  await prisma.progress.createMany({ data: [
    { courseId: partial.id, moduleId: partialLessons[0].moduleId, lessonId: partialLessons[0].id, completed: true },
    // A stale summary must not turn partial progress into 100%.
    { courseId: partial.id, completed: true, lastWatched: new Date('2099-01-01') },
    ...finished.modules[0].lessons.map(lesson => ({
      courseId: finished.id, moduleId: lesson.moduleId, lessonId: lesson.id, completed: true,
    })),
    { courseId: started.id, moduleId: started.modules[0].id, lessonId: started.modules[0].lessons[0].id, position: 10 },
    { courseId: pinned.id, moduleId: pinned.modules[0].id, lessonId: pinned.modules[0].lessons[0].id, position: 10 },
    { courseId: unstarted.id, moduleId: unstarted.modules[0].id, lessonId: unstarted.modules[0].lessons[0].id, completed: true, userId: 'another-user' },
  ] })
  const quizResponse = await submitQuiz(new Request('http://localhost/api/quiz/attempt', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lessonId: quiz.modules[0].lessons[0].id, courseId: quiz.id, moduleId: quiz.modules[0].id, score: 5, totalQuestions: 5, passed: true }),
  }))
  assert.equal(quizResponse.status, 200)

  const initial = await list()
  const partialProgress = initial.courses.find(course => course.id === partial.id)!.progress
  assert.equal(partialProgress.completedLessons, 1)
  assert.equal(partialProgress.totalLessons, 4)
  assert.equal(partialProgress.percentage, 25, 'Count completed lessons across every module')
  assert.ok(Date.parse(partialProgress.lastWatched!) < Date.parse('2099-01-01'), 'Ignore stale summary timestamps')
  assert.equal(initial.courses.find(course => course.id === unstarted.id)!.progress.percentage, 0, 'Ignore other users')
  assert.equal(initial.courses.find(course => course.slug === 'empty')!.progress.percentage, 0)
  assert.deepEqual(slugs(await list('filter=in-progress')), ['partial', 'pinned', 'started'])
  assert.deepEqual(slugs(await list('filter=completed')), ['finished', 'quiz'], 'Completed lessons and quizzes need no summary row')
  assert.deepEqual(slugs(await list('filter=not-started')), ['empty', 'unstarted'])

  for (const sortOrder of ['asc', 'desc']) {
    const expected = (await list(`sortBy=progress&sortOrder=${sortOrder}`)).courses
    assert.equal(expected[0].slug, 'pinned', 'Favorites stay pinned while sorting by progress')
    const percentages = expected.slice(1).map(course => course.progress.percentage)
    assert.deepEqual(percentages, [...percentages].sort((a, b) => sortOrder === 'asc' ? a - b : b - a))
    const paged: string[] = []
    for (let page = 1; page <= Math.ceil(expected.length / 2); page++) {
      const data = await list(`sortBy=progress&sortOrder=${sortOrder}&limit=2&page=${page}`)
      assert.equal(data.pagination.total, expected.length)
      paged.push(...data.courses.map(course => course.id))
    }
    assert.deepEqual(paged, expected.map(course => course.id), 'Sort progress before paginating')
  }

  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/progress')
    assert.equal(options?.keepalive, true, 'Playback saves must survive page navigation')
    return saveProgress(new NextRequest(`http://localhost${url}`, { ...options, signal: options?.signal ?? undefined }))
  }
  try {
    const lesson = partialLessons[1]
    await markCompleteFn(lesson.id, partial.id, lesson.moduleId, 90.75)
    let data = await list()
    assert.equal(data.courses.find(course => course.id === partial.id)!.progress.percentage, 50)
    await saveProgressFn(lesson.id, partial.id, lesson.moduleId, 91.5)
    const saved = await prisma.progress.findUniqueOrThrow({ where: { userId_lessonId: { userId: 'local-user', lessonId: lesson.id } } })
    assert.equal(saved.completed, true, 'A delayed position save must preserve completion')
    assert.equal(saved.position, 91, 'Store whole seconds from media timestamps')
    data = await list()
    assert.equal(data.courses.find(course => course.id === partial.id)!.progress.percentage, 50)

    const undone = await saveProgress(new NextRequest('http://localhost/api/progress', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lessonId: lesson.id, courseId: partial.id, moduleId: lesson.moduleId, position: 91, completed: false }),
    }))
    assert.equal(undone.status, 200)
    assert.equal((await list()).courses.find(course => course.id === partial.id)!.progress.percentage, 25, 'Explicitly marking unfinished still works')

    for (const item of partialLessons.slice(1)) {
      await markCompleteFn(item.id, partial.id, item.moduleId, 90)
    }
    assert.equal((await list()).courses.find(course => course.id === partial.id)!.progress.percentage, 100)
    assert.ok(slugs(await list('filter=completed')).includes('partial'))

    globalThis.fetch = async () => Response.json({ error: 'Unavailable' }, { status: 500 })
    await assert.rejects(markCompleteFn(lesson.id, partial.id, lesson.moduleId, 90), /Failed to save progress/, 'Do not report a failed completion as saved')
  } finally {
    globalThis.fetch = originalFetch
  }

  await prisma.lesson.create({ data: {
    moduleId: partial.modules[0].id, title: 'New lesson', slug: 'new-lesson',
    filePath: 'partial/new.mp4', fileName: 'new.mp4', mimeType: 'video/mp4',
  } })
  assert.equal((await list()).courses.find(course => course.id === partial.id)!.progress.percentage, 80, 'New lessons update the denominator even with a completed summary')
  assert.ok(slugs(await list('filter=in-progress')).includes('partial'))
  assert.ok(!slugs(await list('filter=completed')).includes('partial'))

  console.log('Library progress verification passed: lesson counts, quizzes, filters, pagination, favorites, completion preservation, undo, new lessons and failed saves.')
}

main().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => prisma.$disconnect())
