import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'

/** Keep lesson IDs and learning history when a flat import becomes a folder lesson. */
export async function saveImportedLesson(courseId: string, data: Prisma.LessonUncheckedCreateInput) {
  return prisma.$transaction(async tx => {
    const existing = await tx.lesson.findMany({
      where: {
        module: { courseId },
        type: { not: 'QUIZ' },
        OR: [{ filePath: data.filePath }, { moduleId: data.moduleId, slug: data.slug }],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })
    const original = existing[0]
    if (!original) {
      const lesson = await tx.lesson.create({ data })
      // Commit discovery and its notification together. Rescans keep the same record.
      await tx.lessonNotification.create({ data: { lessonId: lesson.id } })
      return { lesson, created: true }
    }

    for (const duplicate of existing.slice(1)) {
      for (const progress of await tx.progress.findMany({ where: { lessonId: duplicate.id } })) {
        const previous = await tx.progress.findUnique({ where: { userId_lessonId: { userId: progress.userId, lessonId: original.id } } })
        if (previous) {
          const latest = progress.lastWatched > previous.lastWatched ? progress : previous
          await tx.progress.update({ where: { id: previous.id }, data: {
            completed: previous.completed || progress.completed,
            position: latest.position,
            lastWatched: latest.lastWatched,
            moduleId: data.moduleId,
          } })
          await tx.progress.delete({ where: { id: progress.id } })
        } else {
          await tx.progress.update({ where: { id: progress.id }, data: { lessonId: original.id, moduleId: data.moduleId } })
        }
      }
      await tx.bookmark.updateMany({ where: { lessonId: duplicate.id }, data: { lessonId: original.id, moduleId: data.moduleId } })
      const notification = await tx.lessonNotification.findUnique({ where: { lessonId: duplicate.id } })
      if (notification && !await tx.lessonNotification.findUnique({ where: { lessonId: original.id } })) {
        await tx.lessonNotification.update({ where: { id: notification.id }, data: { lessonId: original.id } })
      }
      await tx.lesson.delete({ where: { id: duplicate.id } })
    }
    const lesson = await tx.lesson.update({ where: { id: original.id }, data })
    await tx.progress.updateMany({ where: { lessonId: lesson.id }, data: { moduleId: data.moduleId } })
    await tx.bookmark.updateMany({ where: { lessonId: lesson.id }, data: { moduleId: data.moduleId } })
    return { lesson, created: false }
  })
}
