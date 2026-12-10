import { open, realpath } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { NextRequest } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { databaseWrite } from '@/lib/background-jobs'
import { getCoursesRootPath } from '@/lib/course-settings'
import { CourseLessonError, getActivityParentLesson, targetModule } from '@/lib/course-lessons'
import { MAX_LESSON_PDF_BYTES, readLessonPdf } from '@/lib/lesson-personal-materials'
import { monitorExerciseImport } from '@/lib/exercise-import-cancellation'
import { inspectWorksheet } from '@/lib/exercise-pdf'
import { validateExerciseModel } from '@/lib/exercise-ai'

const summarySelect = {
  id: true, sourceName: true, status: true, lastError: true, pageCount: true, nextPage: true, model: true, questionCount: true,
  lessons: { select: { id: true, title: true }, orderBy: { order: 'asc' as const } },
} as const

export async function visibleImportCourse(slug: string) {
  const course = await prisma.course.findFirst({ where: { slug, hidden: false }, select: { id: true, slug: true, name: true, displayName: true } })
  if (!course) throw new CourseLessonError('Course not found.', 404)
  return course
}

export async function courseImportWorkspace(slug: string) {
  const course = await visibleImportCourse(slug)
  const [modules, jobs] = await Promise.all([
    prisma.module.findMany({
      where: { courseId: course.id }, orderBy: [{ order: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, lessons: {
        orderBy: [{ order: 'asc' }, { id: 'asc' }],
        select: { id: true, title: true, type: true, parentLessonId: true, fileName: true,
          resources: { where: { mimeType: 'application/pdf' }, select: { id: true, title: true }, orderBy: { order: 'asc' } },
          attachments: { select: { id: true, title: true }, orderBy: { createdAt: 'asc' } },
        },
      } },
    }),
    listExerciseImports(course.id),
  ])
  const sources = modules.flatMap(module => module.lessons.flatMap(lesson => [
    ...(lesson.type === 'PDF' ? [{ id: 'lesson:' + lesson.id, title: lesson.fileName }] : []),
    ...lesson.resources.map(resource => ({ id: 'resource:' + resource.id, title: resource.title })),
    ...lesson.attachments.map(item => ({ id: 'attachment:' + item.id, title: item.title })),
  ].map(item => ({ ...item, context: module.name + ' / ' + lesson.title }))))
  return {
    course,
    modules: modules.map(module => ({
      id: module.id, name: module.name,
      lessons: module.lessons.filter(lesson => !lesson.parentLessonId).map(({ id, title, type }) => ({ id, title, type })),
    })),
    sources,
    jobs,
  }
}

export function listExerciseImports(courseId: string) {
  return prisma.exerciseImport.findMany({ where: { courseId }, select: summarySelect, orderBy: { createdAt: 'desc' } })
}

async function courseFile(path: string, signal: AbortSignal) {
  try {
    const root = await realpath(await getCoursesRootPath())
    const file = await realpath(resolve(root, path))
    if (!file.startsWith(root + sep)) throw new CourseLessonError('This PDF is outside the course directory.', 403)
    const handle = await open(file, 'r')
    try {
      const stats = await handle.stat()
      if (!stats.isFile()) throw new CourseLessonError('Choose a PDF file.')
      if (stats.size > MAX_LESSON_PDF_BYTES) throw new CourseLessonError('Choose a PDF of 20 MB or less.', 413)
      return await handle.readFile({ signal })
    } finally { await handle.close() }
  } catch (error) {
    if (error instanceof CourseLessonError) throw error
    throw new CourseLessonError('This course PDF is unavailable on the server.', 404)
  }
}

async function existingSource(courseId: string, key: string, signal: AbortSignal) {
  const [kind, id] = key.split(':')
  const lesson = { module: { courseId } }
  if (id && kind === 'attachment') {
    const file = await prisma.lessonAttachment.findFirst({ where: { id, lesson }, select: { title: true, data: true } })
    if (file) return file
  }
  if (id && kind === 'lesson') {
    const file = await prisma.lesson.findFirst({ where: { ...lesson, id, type: 'PDF' }, select: { fileName: true, filePath: true } })
    if (file) return { title: file.fileName, data: await courseFile(file.filePath, signal) }
  }
  if (id && kind === 'resource') {
    const file = await prisma.lessonResource.findFirst({ where: { id, lesson, mimeType: 'application/pdf' }, select: { title: true, filePath: true } })
    if (file) return { title: file.title, data: await courseFile(file.filePath, signal) }
  }
  throw new CourseLessonError('This PDF is unavailable in this course.', 404)
}

export async function enqueueExerciseImport(slug: string, request: NextRequest) {
  const course = await visibleImportCourse(slug)
  const query = request.nextUrl.searchParams
  const id = z.string().uuid().parse(query.get('requestId'))
  const existing = await prisma.exerciseImport.findFirst({ where: { id, courseId: course.id }, select: summarySelect })
  if (existing) return existing
  const feedbackLanguage = z.string().trim().min(1).max(64).parse(query.get('feedbackLanguage') || 'Worksheet language')
  const model = z.string().trim().min(1).max(200).nullable().parse(query.get('model'))
  if (model) await validateExerciseModel(model)
  const questionCount = z.enum(['10', '20', '40']).nullable().transform(value => value && Number(value)).parse(query.get('questionCount') || null)
  const selected = query.get('source')
  const monitor = monitorExerciseImport(id, request.signal)
  let source: { title: string, data: Buffer }, pageCount: number
  try {
    await monitor.check()
    source = selected ? await existingSource(course.id, selected, monitor.signal) : await readLessonPdf(request, monitor.signal)
    monitor.signal.throwIfAborted()
    if (source.data.length > MAX_LESSON_PDF_BYTES) throw new CourseLessonError('Choose a PDF of 20 MB or less.', 413)
    pageCount = await inspectWorksheet(source.data, monitor.signal)
  } catch (error) {
    const cancelled = await prisma.exerciseImport.findFirst({ where: { id, courseId: course.id, status: 'cancelled' }, select: summarySelect })
    if (cancelled) return cancelled
    if (request.signal.aborted) throw new CourseLessonError('Worksheet upload was interrupted.', 409)
    throw error
  } finally { monitor.stop() }
  const parentLessonId = query.get('parentLessonId') || null
  const beforeLessonId = parentLessonId ? null : query.get('beforeLessonId') || null
  return databaseWrite(() => prisma.$transaction(async tx => {
    const duplicate = await tx.exerciseImport.findFirst({ where: { id, courseId: course.id }, select: summarySelect })
    if (duplicate) return duplicate
    const parent = parentLessonId ? await getActivityParentLesson(course.id, parentLessonId, tx) : null
    const moduleId = parent?.moduleId ?? (await targetModule(course.id, query.get('moduleId') || undefined, tx)).id
    if (beforeLessonId && !await tx.lesson.findFirst({ where: { id: beforeLessonId, moduleId }, select: { id: true } })) {
      throw new CourseLessonError('The insertion point changed. Choose a lesson in the selected module.', 409)
    }
    return tx.exerciseImport.create({ select: summarySelect, data: {
      id, courseId: course.id, moduleId, beforeLessonId, parentLessonId, feedbackLanguage, model, questionCount, pageCount,
      title: source.title.replace(/\.pdf$/i, '').slice(0,200) || 'Worksheet',
      sourceName: source.title, sourceData: source.data,
    } })
  })).catch(async error => {
    // Another request may have committed the same ID while this upload was being read.
    const committed = await prisma.exerciseImport.findFirst({ where: { id, courseId: course.id }, select: summarySelect })
    if (committed) return committed
    throw error
  })
}

export async function cancelExerciseImport(slug: string, query: URLSearchParams) {
  const course = await visibleImportCourse(slug)
  const id = z.string().uuid().parse(query.get('requestId'))
  const sourceName = (query.get('sourceName') || '').split(/[\\/]/).pop()?.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 240) || 'Worksheet upload'
  return databaseWrite(() => prisma.$transaction(async tx => {
    // This write serializes cancellation against the worker's atomic publication.
    await tx.exerciseImport.updateMany({
      where: { id, courseId: course.id, status: { in: ['queued', 'processing', 'failed'] } },
      data: { status: 'cancelled', sourceData: Buffer.alloc(0), batchesJson: '[]', lastError: null, leaseToken: null, leaseExpiresAt: null },
    })
    const existing = await tx.exerciseImport.findUnique({ where: { id }, select: { ...summarySelect, courseId: true } })
    if (existing) {
      if (existing.courseId !== course.id) throw new CourseLessonError('Worksheet not found.', 404)
      if (existing.status !== 'cancelled') throw new CourseLessonError('This worksheet has already been published.', 409)
      const { courseId: _courseId, ...summary } = existing
      return summary
    }
    // A DELETE can arrive before the first upload byte. Keep its request ID so
    // delayed or repeated POSTs cannot queue work or create a destination module.
    return tx.exerciseImport.create({ select: summarySelect, data: {
      id, courseId: course.id, moduleId: '', status: 'cancelled', title: sourceName,
      sourceName, sourceData: Buffer.alloc(0), feedbackLanguage: 'Worksheet language', pageCount: 0,
    } })
  }))
}

export async function retryExerciseImport(id: string) {
  const updated = await prisma.exerciseImport.updateMany({
    where: { id, status: 'failed', course: { hidden: false } }, data: { status: 'queued', lastError: null },
  })
  if (!updated.count) {
    const job = await prisma.exerciseImport.findFirst({ where: { id, course: { hidden: false } }, select: { status: true } })
    if (!job) throw new CourseLessonError('Worksheet not found.', 404)
    if (job.status === 'cancelled') throw new CourseLessonError('This worksheet import was cancelled.', 409)
  }
}

export async function exercisePdf(id: string) {
  const job = await prisma.exerciseImport.findFirst({
    where: { id, status: { not: 'cancelled' }, course: { hidden: false } }, select: { sourceName: true, sourceData: true, pageCount: true },
  })
  if (!job) throw new CourseLessonError('Worksheet not found.', 404)
  return job
}
