import { NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { databaseWrite } from '@/lib/background-jobs'
import { saveCourseLessonState } from '@/lib/course-lesson-state'
import { isLessonActivity } from '@/lib/course-lesson-groups'
import { createLessonUpload, removeLessonUpload } from '@/lib/lesson-upload-storage'
import { completeLessonUploadSession, startLessonUploadSession } from '@/lib/lesson-upload-sessions'
import { queueLessonTranscription } from '@/lib/transcript-store'
import { slugify } from '@/lib/utils'

export class CourseLessonError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

const courseLessonSelect = {
  id: true, title: true, type: true, order: true, moduleId: true,
  fileName: true, filePath: true, thumbnail: true, duration: true,
  parentLessonId: true,
} satisfies Prisma.LessonSelect

const titleSchema = z.string().trim().min(1, 'Enter a lesson title.').max(200, 'Use a title of 200 characters or fewer.')
const placementSchema = z.object({
  moduleId: z.string().min(1).optional(),
  beforeLessonId: z.string().nullable().optional(),
})
const editSchema = placementSchema.extend({
  title: titleSchema.optional(),
  parentLessonId: z.string().min(1).nullable().optional(),
}).strict()

async function courseForSlug(slug: string, client: Prisma.TransactionClient = prisma) {
  const course = await client.course.findFirst({
    where: { slug, hidden: false },
    select: { id: true, slug: true, name: true, displayName: true, thumbnail: true },
  })
  if (!course) throw new CourseLessonError('Course not found.', 404)
  return course
}

export async function targetModule(courseId: string, moduleId: string | undefined, client: Prisma.TransactionClient) {
  const module = await client.module.findFirst({
    where: { courseId, ...(moduleId ? { id: moduleId } : {}) },
    orderBy: [{ order: 'asc' }, { id: 'asc' }],
  })
  if (module) return module
  if (moduleId) throw new CourseLessonError('Choose a module in this course.')
  return client.module.create({ data: { courseId, name: 'Lessons', slug: `lessons-${randomUUID()}`, order: 0 } })
}

export async function getActivityParentLesson(courseId: string, lessonId: string, client: Prisma.TransactionClient) {
  const lesson = await client.lesson.findFirst({
    where: { id: lessonId, module: { courseId } },
    select: { id: true, type: true, moduleId: true },
  })
  if (!lesson || isLessonActivity(lesson.type)) throw new CourseLessonError('Choose a lesson in this course to link this activity to.')
  return lesson
}

export async function uniqueLessonSlug(moduleId: string, desired: string, client: Prisma.TransactionClient, excludeId?: string) {
  const used = new Set((await client.lesson.findMany({
    where: { moduleId, ...(excludeId ? { id: { not: excludeId } } : {}) }, select: { slug: true },
  })).map(lesson => lesson.slug))
  let slug = desired
  for (let suffix = 2; used.has(slug); suffix++) slug = `${desired}-${suffix}`
  return slug
}

/** Insert using a stable neighbouring lesson rather than an index that can go stale. */
export async function placeLessons(lessonIds: string[], moduleId: string, beforeLessonId: string | null | undefined, client: Prisma.TransactionClient) {
  if (beforeLessonId && lessonIds.includes(beforeLessonId)) throw new CourseLessonError('Choose another lesson as the insertion point.')
  const siblings = await client.lesson.findMany({
    where: { moduleId, id: { notIn: lessonIds } }, orderBy: [{ order: 'asc' }, { id: 'asc' }], select: { id: true, order: true },
  })
  const index = beforeLessonId ? siblings.findIndex(lesson => lesson.id === beforeLessonId) : siblings.length
  if (index < 0) throw new CourseLessonError('The insertion point has changed. Choose a lesson in the selected module.', 409)
  siblings.splice(index, 0, ...lessonIds.map(id => ({ id, order: -1 })))
  for (const [order, lesson] of Array.from(siblings.entries())) {
    if (lesson.order !== order) await client.lesson.update({ where: { id: lesson.id }, data: { order } })
  }
}

async function normalizeOrder(moduleId: string, client: Prisma.TransactionClient) {
  const lessons = await client.lesson.findMany({ where: { moduleId }, orderBy: [{ order: 'asc' }, { id: 'asc' }], select: { id: true } })
  for (const [order, lesson] of Array.from(lessons.entries())) await client.lesson.update({ where: { id: lesson.id }, data: { order } })
}

export async function getCourseLessons(slug: string) {
  const course = await courseForSlug(slug)
  const modules = await prisma.module.findMany({
    where: { courseId: course.id }, orderBy: [{ order: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, order: true, lessons: { orderBy: [{ order: 'asc' }, { id: 'asc' }], select: courseLessonSelect } },
  })
  return { course, modules }
}

export async function startCourseLessonUpload(slug: string, fileName: string, size: number) {
  await courseForSlug(slug)
  return startLessonUploadSession(slug, fileName, size)
}

export async function addCourseLesson(slug: string, request: Request, query: URLSearchParams) {
  const title = titleSchema.parse(query.get('title'))
  const placement = placementSchema.parse({ moduleId: query.get('moduleId') || undefined, beforeLessonId: query.get('beforeLessonId') || null })
  const fileName = query.get('fileName') || ''
  // Validate the target before accepting a potentially large upload.
  const course = await courseForSlug(slug)
  if (placement.moduleId && !await prisma.module.findFirst({ where: { id: placement.moduleId, courseId: course.id }, select: { id: true } })) {
    throw new CourseLessonError('Choose a module in this course.')
  }
  if (placement.beforeLessonId && !await prisma.lesson.findFirst({
    where: { id: placement.beforeLessonId, module: { courseId: course.id }, ...(placement.moduleId ? { moduleId: placement.moduleId } : {}) }, select: { id: true },
  })) throw new CourseLessonError('Choose a lesson in the selected module as the insertion point.', 409)
  const uploadId = query.get('uploadId')
  const upload = uploadId
    ? await completeLessonUploadSession(slug, uploadId, fileName, request.signal)
    : await createLessonUpload(request, fileName)
  let lesson
  try {
    lesson = await databaseWrite(() => prisma.$transaction(async client => {
      await courseForSlug(slug, client)
      const module = await targetModule(course.id, placement.moduleId, client)
      const lessonSlug = await uniqueLessonSlug(module.id, slugify(title), client)
      const created = await client.lesson.create({ data: {
        moduleId: module.id, title, slug: lessonSlug, order: 0, type: 'VIDEO',
        filePath: upload.filePath, fileName, mimeType: upload.mimeType, duration: upload.duration,
      } })
      await placeLessons([created.id], module.id, placement.beforeLessonId, client)
      await client.lessonNotification.create({ data: { lessonId: created.id } })
      await saveCourseLessonState(course.id, client)
      return client.lesson.findUniqueOrThrow({ where: { id: created.id }, select: courseLessonSelect })
    }))
  } catch (error) {
    await upload.remove()
    throw error
  }
  try { await queueLessonTranscription(lesson.id, { created: true }) }
  catch (error) { console.error('Could not queue uploaded lesson transcription:', error) }
  return lesson
}

export async function editCourseLesson(slug: string, lessonId: string, body: unknown) {
  const edit = editSchema.parse(body)
  if (!Object.keys(edit).length) throw new CourseLessonError('Choose a lesson change to save.')
  return databaseWrite(() => prisma.$transaction(async client => {
    const course = await courseForSlug(slug, client)
    const existing = await client.lesson.findFirst({ where: { id: lessonId, module: { courseId: course.id } } })
    if (!existing) throw new CourseLessonError('Lesson not found.', 404)
    if (edit.parentLessonId !== undefined) {
      if (!isLessonActivity(existing.type)) throw new CourseLessonError('Only exercises and quizzes can be linked to a lesson.')
      if (edit.parentLessonId) await getActivityParentLesson(course.id, edit.parentLessonId, client)
    }
    const moving = edit.moduleId !== undefined || edit.beforeLessonId !== undefined
    const module = await targetModule(course.id, edit.moduleId || existing.moduleId, client)
    const changedModule = module.id !== existing.moduleId
    const lessonSlug = changedModule ? await uniqueLessonSlug(module.id, existing.slug, client, lessonId) : existing.slug
    await client.lesson.update({ where: { id: lessonId }, data: {
      ...(edit.title !== undefined ? { title: edit.title } : {}), moduleId: module.id, slug: lessonSlug,
      parentLessonId: edit.parentLessonId,
    } })
    if (moving) await placeLessons([lessonId], module.id, edit.beforeLessonId, client)
    if (changedModule) {
      await normalizeOrder(existing.moduleId, client)
      await client.progress.updateMany({ where: { lessonId }, data: { moduleId: module.id } })
      await client.bookmark.updateMany({ where: { lessonId }, data: { moduleId: module.id } })
    }
    await saveCourseLessonState(course.id, client)
    return client.lesson.findUniqueOrThrow({ where: { id: lessonId }, select: courseLessonSelect })
  }))
}

export async function removeCourseLesson(slug: string, lessonId: string) {
  const filePath = await databaseWrite(() => prisma.$transaction(async client => {
    const course = await courseForSlug(slug, client)
    const lesson = await client.lesson.findFirst({ where: { id: lessonId, module: { courseId: course.id } } })
    if (!lesson) throw new CourseLessonError('Lesson not found.', 404)
    await client.lesson.delete({ where: { id: lessonId } })
    await normalizeOrder(lesson.moduleId, client)
    await saveCourseLessonState(course.id, client, lesson.filePath)
    return lesson.filePath
  }))
  // Only the helper's reserved app-upload paths can be removed. Imported sources remain intact.
  try { await removeLessonUpload(filePath) }
  catch (error) { console.error('Could not clean up removed lesson upload:', error) }
}

export function courseLessonErrorResponse(error: unknown) {
  if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message || 'Invalid lesson details.' }, { status: 400 })
  const status = (error as { status?: unknown })?.status
  if (error instanceof Error && typeof status === 'number' && status >= 400 && status <= 599) {
    return NextResponse.json({ error: error.message }, { status })
  }
  console.error('Course lesson management error:', error)
  return NextResponse.json({ error: 'Could not save the lesson. Please try again.' }, { status: 500 })
}
