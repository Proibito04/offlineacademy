import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'

type Client = Prisma.TransactionClient
type LessonOverride = { title: string; moduleId: string; slug: string; order: number }
type CourseLessonState = { version: 1; removedPaths: string[]; lessons: Record<string, LessonOverride> }

export class RemovedCourseLessonError extends Error {}

export const courseLessonStateKey = (courseId: string) => `courseLessons:${courseId}`

export async function readCourseLessonState(courseId: string, client: Client = prisma): Promise<CourseLessonState | null> {
  const setting = await client.setting.findUnique({ where: { key: courseLessonStateKey(courseId) } })
  if (!setting) return null
  const state = JSON.parse(setting.value) as CourseLessonState
  if (state.version !== 1 || !Array.isArray(state.removedPaths) || !state.lessons) throw new Error('Invalid saved course lesson settings.')
  return state
}

/** Save every current position, so inserting between imported lessons survives a rescan. */
export async function saveCourseLessonState(courseId: string, client: Client, removedPath?: string) {
  const previous = await readCourseLessonState(courseId, client)
  const lessons = await client.lesson.findMany({
    where: { module: { courseId } },
    select: { filePath: true, title: true, moduleId: true, slug: true, order: true },
  })
  const state: CourseLessonState = {
    version: 1,
    removedPaths: Array.from(new Set([...(previous?.removedPaths || []), ...(removedPath ? [removedPath] : [])])),
    lessons: Object.fromEntries(lessons.map(({ filePath, ...lesson }) => [filePath, lesson])),
  }
  await client.setting.upsert({
    where: { key: courseLessonStateKey(courseId) },
    create: { key: courseLessonStateKey(courseId), value: JSON.stringify(state) },
    update: { value: JSON.stringify(state) },
  })
}

/** Imported media keeps its identity and source path while presentation belongs to the user. */
export async function managedImportedLessonData(courseId: string, data: Prisma.LessonUncheckedCreateInput, client: Client) {
  const state = await readCourseLessonState(courseId, client)
  if (!state) return data
  if (state.removedPaths.includes(data.filePath)) throw new RemovedCourseLessonError('This lesson was removed from the course.')
  const saved = Object.prototype.hasOwnProperty.call(state.lessons, data.filePath) ? state.lessons[data.filePath] : null
  if (saved && await client.module.findFirst({ where: { id: saved.moduleId, courseId }, select: { id: true } })) {
    return { ...data, ...saved }
  }
  const existing = await client.lesson.findFirst({ where: { filePath: data.filePath, module: { courseId } } })
  if (existing) return { ...data, slug: existing.slug, order: existing.order }
  // New discoveries are appended, never allowed to overwrite a manually chosen position.
  const last = await client.lesson.aggregate({ where: { moduleId: data.moduleId }, _max: { order: true } })
  const used = new Set((await client.lesson.findMany({ where: { moduleId: data.moduleId }, select: { slug: true } })).map(lesson => lesson.slug))
  let slug = data.slug
  for (let suffix = 2; used.has(slug); suffix++) slug = `${data.slug}-${suffix}`
  return { ...data, slug, order: (last._max.order ?? -1) + 1 }
}
