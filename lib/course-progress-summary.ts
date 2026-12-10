import type { Prisma } from '@prisma/client'

export async function updateCourseProgress(client: Prisma.TransactionClient, courseId: string, position: number) {
  const userId = 'local-user'
  const remaining = await client.lesson.count({
    where: { module: { courseId }, progress: { none: { userId, completed: true } } },
  })
  const identity = { userId, courseId, moduleId: null, lessonId: null }
  const data = { ...identity, position, completed: remaining === 0, lastWatched: new Date() }
  const previous = await client.progress.findFirst({ where: identity, select: { id: true } })
  if (previous) await client.progress.update({ where: { id: previous.id }, data })
  else await client.progress.create({ data })
}
