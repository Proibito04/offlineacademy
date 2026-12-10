import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, cp, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { scanCoursesDirectory } from '@/lib/scanner'
import { discoverCourseLayout } from '@/lib/course-layout'
import { courseFileUrl } from '@/lib/course-file-url'
import { GET as fileResponse } from '@/app/api/files/[...path]/route'

// Use a fresh disposable database: DATABASE_URL=file:/tmp/.../test.db.
async function main() {
  assert.match(process.env.DATABASE_URL || '', /^file:\/tmp\//, 'Use a temporary database')
  assert.equal(await prisma.course.count(), 0, 'Use an empty database')
  const root = await mkdtemp(join(tmpdir(), 'nested-courses-'))
  const originalRoot = process.env.COURSES_ROOT
  process.env.COURSES_ROOT = root
  const write = async (path: string, content = '') => {
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, content)
  }
  const json = (path: string, value: unknown) => write(path, JSON.stringify(value))
  try {
    const course = join(root, 'Exported Course')
    const unit = join(course, '2-Unité 1')
    const lesson = join(unit, '2-#1.1 - Leçon 100%')
    await json(join(course, '.course.json'), { courseName: 'French A2', modules: [
      { index: 1, title: 'Getting started', moduleDirName: '' },
      { index: 2, title: 'La vie', moduleDirName: '2-Unité 1' },
    ] })
    const metadata = { lessonId: 'stable-lesson', title: 'Leçon 1', moduleIndex: 2,
      moduleTitle: 'La vie', moduleDirName: '2-Unité 1', lessonIndex: 2,
      relativePath: '2-Unité 1/2-#1.1 - Leçon 100%/index.html' }
    await json(join(lesson, 'lesson.json'), metadata)
    await write(join(lesson, 'video.mp4'), '0123456789')
    await write(join(lesson, 'video.fr.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nBonjour\n')
    await write(join(lesson, 'index.html'), '<img src="assets/été.png"><a href="resources/课程.pdf">Cours</a>')
    await write(join(lesson, 'assets/été.png'), 'image')
    await write(join(lesson, 'resources/课程.pdf'), 'pdf')
    await write(join(lesson, 'resources/écoute #1.mp3'), 'audio')
    await write(join(lesson, 'resources/extra.mp4'), 'bonus')
    await write(join(lesson, 'resources/exercises/practice.zip'), 'zip')
    await cp(lesson, join(course, 'Old lesson copy'), { recursive: true })
    await write(join(course, 'Old unit', '01 - Previously flattened.mp4'), 'old copy')
    await json(join(course, '1-Welcome', 'lesson.json'), { lessonId: 'welcome', title: 'Welcome', moduleDirName: '', moduleIndex: 1, lessonIndex: 1 })
    await write(join(course, '1-Welcome', 'video.mp4'), 'welcome')
    await write(join(unit, '10-Reading', 'lesson.json'), '{invalid')
    await write(join(unit, '10-Reading', 'index.html'), '<p>Read this</p>')
    await mkdir(join(unit, '11-Empty'), { recursive: true })
    await mkdir(join(course, '3-Empty unit'), { recursive: true })
    await write(join(course, 'assets', 'course-cover.jpg'), 'cover')
    await write(join(course, 'index.html'), 'course navigation')
    await write(join(root, 'Flat Course', '01 - Module', '01 - Video.mp4'), 'flat')
    await write(join(root, 'Flat Course', '01 - Module', '01 - Video.es.srt'), '1\n00:00:00,000 --> 00:00:01,000\nHola\n')
    await write(join(root, 'Flat Course', '01 - Module', '02 - Notes.pdf'), 'notes')
    await write(join(root, 'Reading Course', '01 - Book.pdf'), 'book')
    await write(join(root, 'Generic Course', '01 - Unit', '02 - Lesson', 'video.mp4'), 'generic')

    // Simulate the previous scanner's video + metadata rows, with real learning history.
    const legacyCourse = await prisma.course.create({ data: { name: 'Exported Course', slug: 'exported-course', path: course } })
    const legacyModule = await prisma.module.create({ data: { name: '1-Welcome', slug: '1-welcome', courseId: legacyCourse.id } })
    const legacyVideo = await prisma.lesson.create({ data: {
      moduleId: legacyModule.id, title: 'video', slug: 'video', fileName: 'video.mp4',
      filePath: 'Exported Course/1-Welcome/video.mp4', mimeType: 'video/mp4', type: 'VIDEO',
      createdAt: new Date('2020-01-01'),
    } })
    await prisma.lesson.create({ data: {
      moduleId: legacyModule.id, title: 'lesson', slug: 'lesson', fileName: 'lesson.json',
      filePath: 'Exported Course/1-Welcome/lesson.json', mimeType: 'application/json', type: 'JSON',
    } })
    await prisma.progress.create({ data: { courseId: legacyCourse.id, moduleId: legacyModule.id, lessonId: legacyVideo.id, position: 50, completed: true, lastWatched: new Date('2020-01-01') } })
    const legacyBookmark = await prisma.bookmark.create({ data: { courseId: legacyCourse.id, moduleId: legacyModule.id, lessonId: legacyVideo.id, position: 20, note: 'Before migration' } })
    await prisma.lessonNote.create({ data: { lessonId: legacyVideo.id, content: 'Original lesson note' } })

    // These byte fixtures exercise discovery/streaming rather than real video decoding.
    const scan = await scanCoursesDirectory({ skipVideoMetadata: true, autoFetchQuizzes: false })
    assert.deepEqual(scan.errors, [])
    assert.equal(scan.coursesCreated, 3)
    assert.equal(scan.lessonsCreated, 6)
    const exported = await prisma.course.findUniqueOrThrow({ where: { slug: 'exported-course' }, include: {
      modules: { orderBy: { order: 'asc' }, include: { lessons: { orderBy: { order: 'asc' }, include: { resources: true, subtitles: true } } } },
    } })
    assert.equal(exported.displayName, 'French A2')
    assert.deepEqual(exported.modules.map(module => module.name), ['Getting started', 'La vie'])
    assert.equal(exported.modules[0].lessons[0].id, legacyVideo.id, 'Moving a lesson must preserve its URL and history')
    assert.equal((await prisma.lessonNote.findUniqueOrThrow({ where: { lessonId: legacyVideo.id } })).content, 'Original lesson note')
    assert.equal((await prisma.bookmark.findUniqueOrThrow({ where: { id: legacyBookmark.id } })).moduleId, exported.modules[0].id)
    assert.equal(await prisma.module.count({ where: { id: legacyModule.id } }), 0)
    const nested = exported.modules[1].lessons[0]
    assert.equal(nested.title, 'Leçon 1')
    assert.equal(nested.filePath, relative(root, join(lesson, 'video.mp4')))
    assert.equal(nested.resources.length, 4)
    assert.equal(nested.subtitles[0].lang, 'fr')
    assert.match(nested.contentPath!, /index.html$/)
    assert.equal(exported.modules[1].lessons[1].type, 'HTML')
    const flat = await prisma.lesson.findFirstOrThrow({ where: { title: '01 - Video' }, include: { subtitles: true } })
    assert.equal(flat.slug, '01-video')
    assert.equal(flat.subtitles[0].lang, 'es')

    await prisma.progress.create({ data: { courseId: exported.id, moduleId: nested.moduleId, lessonId: nested.id, position: 123, completed: true } })
    await prisma.bookmark.create({ data: { courseId: exported.id, moduleId: nested.moduleId, lessonId: nested.id, position: 42, note: 'Keep this' } })
    await json(join(lesson, 'lesson.json'), { ...metadata, title: 'Updated title' })
    await rm(join(lesson, 'resources/extra.mp4'))
    await write(join(lesson, 'resources/new.pdf'), 'new')
    // A partially completed old import can contain both the old and new video rows.
    const duplicateModule = await prisma.module.create({ data: { name: 'Old copy', slug: 'old-copy', courseId: exported.id } })
    const duplicate = await prisma.lesson.create({ data: {
      moduleId: duplicateModule.id, title: 'video', slug: 'video', fileName: 'video.mp4',
      filePath: legacyVideo.filePath, mimeType: 'video/mp4', type: 'VIDEO',
    } })
    await prisma.progress.create({ data: { courseId: exported.id, moduleId: duplicateModule.id, lessonId: duplicate.id, position: 80, completed: false } })
    const duplicateBookmark = await prisma.bookmark.create({ data: { courseId: exported.id, moduleId: duplicateModule.id, lessonId: duplicate.id, position: 60, note: 'After migration' } })
    await prisma.lessonNote.create({ data: { lessonId: duplicate.id, content: 'Note from duplicate import' } })
    const duplicatePdf = await prisma.lessonAttachment.create({ data: {
      lessonId: duplicate.id, title: 'Personal notes.pdf', data: Buffer.from('%PDF-1.4\nnotes'), size: 14,
    } })
    await prisma.lessonNote.create({ data: { lessonId: nested.id, content: 'Nested lesson note' } })
    const nestedPdf = await prisma.lessonAttachment.create({ data: {
      lessonId: nested.id, title: 'Exercises.pdf', data: Buffer.from('%PDF-1.4\nexercises'), size: 18,
    } })
    // Old auxiliary pages must be retained if users attached personal materials.
    const shadowWithNote = await prisma.lesson.create({ data: {
      moduleId: nested.moduleId, title: 'Legacy lesson metadata', slug: 'legacy-metadata-note', fileName: 'lesson.json',
      filePath: relative(root, join(lesson, 'lesson.json')), mimeType: 'application/json', type: 'JSON',
      note: { create: { content: 'Keep my metadata note' } },
    } })
    const shadowWithPdf = await prisma.lesson.create({ data: {
      moduleId: nested.moduleId, title: 'Legacy lesson page', slug: 'legacy-html-pdf', fileName: 'index.html',
      filePath: nested.contentPath!, mimeType: 'text/html', type: 'HTML',
      attachments: { create: { title: 'Saved.pdf', data: Buffer.from('%PDF-1.4\nsaved'), size: 14 } },
    } })
    const rescan = await scanCoursesDirectory({ skipVideoMetadata: true, autoFetchQuizzes: false })
    assert.deepEqual(rescan.errors, [])
    assert.equal(rescan.lessonsCreated, 0)
    assert.equal(await prisma.lesson.count({ where: { filePath: legacyVideo.filePath } }), 1)
    const migratedProgress = await prisma.progress.findFirstOrThrow({ where: { lessonId: legacyVideo.id } })
    assert.equal(migratedProgress.position, 80)
    assert.equal(migratedProgress.completed, true)
    assert.equal((await prisma.bookmark.findUniqueOrThrow({ where: { id: duplicateBookmark.id } })).lessonId, legacyVideo.id)
    const mergedNote = await prisma.lessonNote.findUniqueOrThrow({ where: { lessonId: legacyVideo.id } })
    assert.equal(mergedNote.content, 'Original lesson note\n\n---\n\nNote from duplicate import', 'Duplicate reconciliation must keep both personal notes')
    assert.equal((await prisma.lessonAttachment.findUniqueOrThrow({ where: { id: duplicatePdf.id } })).lessonId, legacyVideo.id, 'Duplicate PDFs must move to the retained lesson')
    assert.equal((await prisma.lessonNote.findUniqueOrThrow({ where: { lessonId: nested.id } })).content, 'Nested lesson note')
    assert.equal((await prisma.lessonAttachment.findUniqueOrThrow({ where: { id: nestedPdf.id } })).data.toString(), '%PDF-1.4\nexercises')
    assert.equal((await prisma.lessonNote.findUniqueOrThrow({ where: { lessonId: shadowWithNote.id } })).content, 'Keep my metadata note')
    assert.equal(await prisma.lessonAttachment.count({ where: { lessonId: shadowWithPdf.id } }), 1, 'Auxiliary retirement must preserve attached PDFs')
    const updated = await prisma.lesson.findUniqueOrThrow({ where: { id: nested.id }, include: { progress: true, bookmarks: true, resources: true } })
    assert.equal(updated.title, 'Updated title')
    assert.equal(updated.progress[0].position, 123)
    assert.equal(updated.progress[0].completed, true)
    assert.equal(updated.bookmarks[0].note, 'Keep this')
    assert.equal(updated.resources.length, 4)
    assert(updated.resources.some(resource => resource.title === 'new.pdf'))
    assert(!updated.resources.some(resource => resource.title === 'extra.mp4'))
    assert.equal((await prisma.lesson.findUniqueOrThrow({ where: { id: flat.id } })).slug, flat.slug)

    const request = (path: string, headers = {}, query = '') => fileResponse(new NextRequest('http://localhost' + courseFileUrl(path) + query, { headers }), { params: Promise.resolve({ path: path.split('/') }) })
    assert(courseFileUrl(nested.filePath).includes('%23'))
    assert(courseFileUrl(nested.filePath).includes('%25'))
    let response = await request(nested.filePath, { range: 'bytes=2-5' })
    assert.equal(response.status, 206)
    assert.equal(await response.text(), '2345')
    response = await request(nested.filePath, { range: 'bytes=-3' })
    assert.equal(await response.text(), '789')
    assert.equal((await request(nested.filePath, { range: 'bytes=oops' })).status, 416)
    response = await request(relative(root, join(lesson, 'resources/课程.pdf')), {}, '?download=1')
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-disposition')!, /^attachment;.*filename\*=UTF-8''/)
    assert.equal(await response.text(), 'pdf')
    response = await request(nested.contentPath!)
    assert.match(response.headers.get('content-security-policy')!, /script-src 'none'/)
    assert.match(await response.text(), /assets\/été.png/)
    const outside = root + '-outside'
    await mkdir(outside)
    await write(join(outside, 'secret.txt'), 'outside')
    await symlink(outside, join(course, 'escape'))
    assert.equal((await request('../' + outside.split('/').pop() + '/secret.txt')).status, 403)
    assert.equal((await request('Exported Course/escape/secret.txt')).status, 403)
    await rm(outside, { recursive: true })
    console.log('Passed: flat/nested/root courses, metadata, ordering, duplicate IDs, empty folders, subtitles, resource updates, stable progress/bookmarks/notes/PDFs, auxiliary lesson preservation, Unicode URLs/downloads, ranges and file boundaries.')

    if (process.env.PREVIEW_COURSE) {
      const preview = await discoverCourseLayout(process.env.PREVIEW_COURSE)
      console.log('Read-only source preview:', JSON.stringify({
        title: preview.title,
        modules: preview.modules.map(module => ({ title: module.name, lessons: module.lessons.length })),
        lessons: preview.modules.reduce((total, module) => total + module.lessons.length, 0),
        resources: preview.modules.flatMap(module => module.lessons).reduce((total, lesson) => total + lesson.resources.length, 0),
      }, null, 2))
    }
  } finally {
    if (originalRoot === undefined) delete process.env.COURSES_ROOT
    else process.env.COURSES_ROOT = originalRoot
    await rm(root, { recursive: true, force: true })
    await rm(join(process.cwd(), 'public/thumbnails/courses/exported-course-thumb.jpg'), { force: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => prisma.$disconnect())
