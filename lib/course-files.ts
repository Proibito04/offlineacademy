import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { NextRequest } from 'next/server'
import { databaseWrite } from '@/lib/background-jobs'
import { MAX_COURSE_FILE_BYTES } from '@/lib/course-file-types'
import { LessonMaterialError, hasPdfHeader, readMaterialUpload, sanitizeMaterialName } from '@/lib/lesson-personal-materials'
import { prisma } from '@/lib/prisma'

export const courseFileMetadataSelect = { id: true, title: true, mimeType: true, size: true } as const
const fileEntrySelect = { ...courseFileMetadataSelect, links: { select: { lessonId: true } } } as const

const compoundDocument = Buffer.from('d0cf11e0a1b11ae1', 'hex')
const zipHeader = Buffer.from('504b0304', 'hex')
const pngHeader = Buffer.from('89504e470d0a1a0a', 'hex')
const jpegHeader = Buffer.from('ffd8ff', 'hex')

function startsWith(data: Buffer, header: Buffer) {
  return data.subarray(0, header.length).equals(header)
}

function utf8Text(data: Buffer) {
  if (data.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data)
    return true
  } catch {
    return false
  }
}

const jpeg = { mimeType: 'image/jpeg', matches: (data: Buffer) => startsWith(data, jpegHeader) }
const formats: Record<string, { mimeType: string; matches: (data: Buffer) => boolean }> = {
  '.pdf': { mimeType: 'application/pdf', matches: hasPdfHeader },
  '.doc': { mimeType: 'application/msword', matches: data => startsWith(data, compoundDocument) },
  '.docx': {
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    matches: data => startsWith(data, zipHeader) && data.includes('[Content_Types].xml') && data.includes('word/document.xml'),
  },
  '.ppt': { mimeType: 'application/vnd.ms-powerpoint', matches: data => startsWith(data, compoundDocument) },
  '.pptx': {
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    matches: data => startsWith(data, zipHeader) && data.includes('[Content_Types].xml') && data.includes('ppt/presentation.xml'),
  },
  '.txt': { mimeType: 'text/plain', matches: utf8Text },
  '.png': { mimeType: 'image/png', matches: data => startsWith(data, pngHeader) },
  '.jpg': jpeg,
  '.jpeg': jpeg,
  '.gif': { mimeType: 'image/gif', matches: data => /^GIF8[79]a$/.test(data.subarray(0, 6).toString('latin1')) },
  '.webp': {
    mimeType: 'image/webp',
    matches: data => data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP',
  },
}

async function readCourseFile(request: NextRequest) {
  const { file, form } = await readMaterialUpload(request, MAX_COURSE_FILE_BYTES, 'file')
  const name = sanitizeMaterialName(file.name)
  const dot = name.lastIndexOf('.')
  const extension = dot >= 0 ? name.slice(dot) : ''
  const format = formats[extension.toLowerCase()]
  if (!format) throw new LessonMaterialError('Choose a PDF, Word document, PowerPoint, text file, or supported image.', 415)
  const data = Buffer.from(await file.arrayBuffer())
  if (!format.matches(data)) throw new LessonMaterialError('The contents do not match the file type.', 415)
  const title = Array.from(name.slice(0, dot)).slice(0, 240 - extension.length).join('').trim() + extension
  const lessonIds = form.getAll('lessonId')
  const lessonId = lessonIds[0]
  if (lessonIds.length > 1 || (lessonId !== undefined && (typeof lessonId !== 'string' || !lessonId.trim()))) {
    throw new LessonMaterialError('Choose a lesson in this course.', 400)
  }
  return {
    lessonId,
    file: { title, mimeType: format.mimeType, size: data.length, sha256: createHash('sha256').update(data).digest('hex'), data },
  }
}

export async function requireCourseForFiles(slug: string, client: Prisma.TransactionClient = prisma) {
  const course = await client.course.findUnique({
    where: { slug, hidden: false },
    select: { id: true, slug: true, name: true, displayName: true, thumbnail: true, favorited: true },
  })
  if (!course) throw new LessonMaterialError('Course not found.', 404)
  return course
}

async function requireCourseLesson(courseId: string, lessonId: string, client: Prisma.TransactionClient) {
  if (!await client.lesson.findUnique({ where: { id: lessonId, module: { courseId } }, select: { id: true } })) {
    throw new LessonMaterialError('Lesson not found in this course.', 404)
  }
}

export function listCourseFiles(courseId: string) {
  return prisma.courseFile.findMany({
    where: { courseId, course: { hidden: false } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: fileEntrySelect,
  })
}

export function listLessonCourseFiles(courseId: string, lessonId: string) {
  return prisma.courseFile.findMany({
    where: { courseId, course: { hidden: false }, links: { some: { lessonId } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: courseFileMetadataSelect,
  })
}

export async function uploadCourseFile(slug: string, request: NextRequest) {
  await requireCourseForFiles(slug)
  const { file, lessonId } = await readCourseFile(request)
  return databaseWrite(() => prisma.$transaction(async tx => {
    const { id: courseId } = await requireCourseForFiles(slug, tx)
    if (lessonId) await requireCourseLesson(courseId, lessonId, tx)
    const { title, sha256 } = file
    const stored = await tx.courseFile.upsert({
      where: { courseId_title_sha256: { courseId, title, sha256 } },
      create: { courseId, ...file },
      update: {},
      select: fileEntrySelect,
    })
    if (!lessonId || stored.links.some(link => link.lessonId === lessonId)) return stored
    await tx.lessonCourseFile.create({ data: { fileId: stored.id, lessonId } })
    return { ...stored, links: [...stored.links, { lessonId }] }
  }))
}

export async function setCourseFileLessonLink(slug: string, fileId: string, lessonId: string, linked: boolean) {
  return databaseWrite(() => prisma.$transaction(async tx => {
    const { id: courseId } = await requireCourseForFiles(slug, tx)
    if (!await tx.courseFile.findUnique({ where: { id: fileId, courseId }, select: { id: true } })) {
      throw new LessonMaterialError('File not found in this course.', 404)
    }
    await requireCourseLesson(courseId, lessonId, tx)
    if (linked) {
      await tx.lessonCourseFile.upsert({
        where: { lessonId_fileId: { lessonId, fileId } },
        create: { lessonId, fileId },
        update: {},
      })
    } else {
      await tx.lessonCourseFile.deleteMany({ where: { lessonId, fileId } })
    }
  }))
}
