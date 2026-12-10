import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { managedImportedLessonData } from '@/lib/course-lesson-state'

/** Keep lesson IDs and learning history when a flat import becomes a folder lesson. */
export async function saveImportedLesson(courseId: string, data: Prisma.LessonUncheckedCreateInput) {
  return prisma.$transaction(async tx => {
    data = await managedImportedLessonData(courseId, data, tx)
    const existing = await tx.lesson.findMany({
      where: {
        module: { courseId },
        type: { notIn: ['QUIZ', 'EXERCISE'] },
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
      const duplicateNote = await tx.lessonNote.findUnique({ where: { lessonId: duplicate.id } })
      if (duplicateNote) {
        const originalNote = await tx.lessonNote.findUnique({ where: { lessonId: original.id } })
        if (!originalNote) {
          await tx.lessonNote.update({ where: { lessonId: duplicate.id }, data: { lessonId: original.id } })
        } else if (duplicateNote.content && originalNote.content !== duplicateNote.content) {
          // Both rows can have personal notes. Retain both rather than silently
          // discarding one when an older import is reconciled with the lesson.
          await tx.lessonNote.update({ where: { lessonId: original.id }, data: {
            content: originalNote.content ? `${originalNote.content}\n\n---\n\n${duplicateNote.content}` : duplicateNote.content,
            updatedAt: originalNote.updatedAt > duplicateNote.updatedAt ? originalNote.updatedAt : duplicateNote.updatedAt,
          } })
        }
      }
      await tx.lessonAttachment.updateMany({ where: { lessonId: duplicate.id }, data: { lessonId: original.id } })
      const fileLinks = await tx.lessonCourseFile.findMany({ where: { lessonId: duplicate.id }, select: { fileId: true } })
      for (const { fileId } of fileLinks) {
        const link = { lessonId: original.id, fileId }
        await tx.lessonCourseFile.upsert({ where: { lessonId_fileId: link }, create: link, update: {} })
      }
      const notification = await tx.lessonNotification.findUnique({ where: { lessonId: duplicate.id } })
      if (notification && !await tx.lessonNotification.findUnique({ where: { lessonId: original.id } })) {
        await tx.lessonNotification.update({ where: { id: notification.id }, data: { lessonId: original.id } })
      }
      const transcript = await tx.lessonTranscript.findUnique({ where: { lessonId: duplicate.id } })
      if (transcript && !await tx.lessonTranscript.findUnique({ where: { lessonId: original.id } })) {
        await tx.lessonTranscript.update({ where: { lessonId: duplicate.id }, data: { lessonId: original.id } })
      }
      const transcriptionJob = await tx.transcriptionJob.findUnique({ where: { lessonId: duplicate.id } })
      if (transcriptionJob && !await tx.transcriptionJob.findUnique({ where: { lessonId: original.id } })) {
        // Moving the lease must also fence a worker processing the soon-to-be-deleted ID.
        await tx.transcriptionJob.update({ where: { lessonId: duplicate.id }, data: {
          lessonId: original.id, status: 'queued', attempts: 0,
          leaseToken: null, leaseExpiresAt: null, availableAt: new Date(), lastError: null,
        } })
      }
      const audioJob = await tx.audioEnhancementJob.findUnique({ where: { lessonId: duplicate.id } })
      if (audioJob && !await tx.audioEnhancementJob.findUnique({ where: { lessonId: original.id } })) {
        await tx.audioEnhancementJob.update({ where: { lessonId: duplicate.id }, data: {
          lessonId: original.id,
          ...(audioJob.status === 'processing' ? { status: 'queued', attempts: 0 } : {}),
          leaseToken: null, leaseExpiresAt: null,
        } })
      }
      await tx.lesson.delete({ where: { id: duplicate.id } })
    }
    const lesson = await tx.lesson.update({ where: { id: original.id }, data })
    await tx.progress.updateMany({ where: { lessonId: lesson.id }, data: { moduleId: data.moduleId } })
    await tx.bookmark.updateMany({ where: { lessonId: lesson.id }, data: { moduleId: data.moduleId } })
    return { lesson, created: false }
  })
}
