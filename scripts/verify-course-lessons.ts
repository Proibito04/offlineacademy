import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import sharp from 'sharp'
import { prisma } from '@/lib/prisma'
import { scanCoursesDirectory } from '@/lib/scanner'
import { resolveMediaPath } from '@/lib/transcription'
import { runMediaProcess } from '@/lib/media-process'
import { ensureLessonQuizCache } from '@/lib/quiz'
import { groupCourseLessons } from '@/lib/course-lesson-groups'
import { GET as listLessons, POST as addLesson } from '@/app/api/courses/[slug]/lessons/route'
import { PATCH as editLesson, DELETE as removeLesson } from '@/app/api/courses/[slug]/lessons/[lessonId]/route'
import { GET as serveFile, HEAD as headFile } from '@/app/api/files/[...path]/route'
import { GET as automaticThumbnail } from '@/app/api/lesson/[lessonId]/thumbnail/route'
import { GET as getCover, POST as uploadCover } from '@/app/api/lesson/[lessonId]/cover/route'
import { POST as getLessonQuiz } from '@/app/api/quiz/route'
import { DELETE as removeCourse } from '@/app/api/courses/[slug]/route'

type LessonView = { id: string; title: string; type: string; moduleId: string; order: number; thumbnail: string | null; parentLessonId: string | null }
type ModuleView = { id: string; name: string; order: number; lessons: LessonView[] }
type CourseView = { course: { id: string; slug: string }; modules: ModuleView[] }

// DATABASE_URL=file:/tmp/.../test.db bun --bun prisma db push, then run with:
// bun --conditions=react-server scripts/verify-course-lessons.ts
// This exercise creates real media and never touches an existing library/database.
async function main() {
  assert.match(process.env.DATABASE_URL || '', /^file:\/tmp\//, 'Use a disposable SQLite database under /tmp.')
  assert.equal(await prisma.course.count(), 0, 'Use an empty, disposable database.')
  assert.equal(await prisma.setting.count(), 0, 'Use an empty, disposable database.')
  const directory = await mkdtemp(join(tmpdir(), 'offlineacademy-course-lessons-'))
  const originalEnvironment = {
    COURSES_ROOT: process.env.COURSES_ROOT,
    LESSON_UPLOAD_DIR: process.env.LESSON_UPLOAD_DIR,
    TRANSCRIPTION_ENABLED: process.env.TRANSCRIPTION_ENABLED,
  }
  process.env.COURSES_ROOT = join(directory, 'courses')
  process.env.LESSON_UPLOAD_DIR = join(directory, 'uploads')
  process.env.TRANSCRIPTION_ENABLED = 'false'
  const coursesRoot = process.env.COURSES_ROOT

  const context = (slug: string) => ({ params: Promise.resolve({ slug }) })
  const lessonContext = (slug: string, lessonId: string) => ({ params: Promise.resolve({ slug, lessonId }) })
  const url = (slug: string) => `http://localhost/api/courses/${encodeURIComponent(slug)}/lessons`
  const list = async (slug: string): Promise<CourseView> => {
    const response = await listLessons(new NextRequest(url(slug)), context(slug))
    assert.equal(response.status, 200)
    return response.json()
  }
  const patch = (slug: string, lessonId: string, data: unknown) => editLesson(new NextRequest(`${url(slug)}/${lessonId}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  }), lessonContext(slug, lessonId))
  const remove = (slug: string, lessonId: string) => removeLesson(new NextRequest(`${url(slug)}/${lessonId}`, { method: 'DELETE' }), lessonContext(slug, lessonId))
  const lessonIds = (view: CourseView, moduleId: string) => view.modules.find(module => module.id === moduleId)!.lessons.map(lesson => lesson.id)
  const ordering = (view: CourseView) => view.modules.map(module => ({
    id: module.id, lessons: module.lessons.map(lesson => ({ id: lesson.id, title: lesson.title, order: lesson.order })),
  }))
  const file = async (filePath: string, range?: string, head = false) => {
    const path = filePath.split('/')
    const request = new NextRequest(`http://localhost/api/files/${path.map(encodeURIComponent).join('/')}`, {
      method: head ? 'HEAD' : 'GET', headers: range ? { Range: range } : {},
    })
    return (head ? headFile : serveFile)(request, { params: Promise.resolve({ path }) })
  }

  try {
    await mkdir(coursesRoot, { recursive: true })
    const fixture = join(directory, 'fixture.mp4')
    await runMediaProcess(process.env.FFMPEG_PATH || 'ffmpeg', [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=128x72:r=10',
      '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '1', '-c:v', 'mpeg4', '-c:a', 'aac',
      '-movflags', '+faststart', fixture,
    ])
    const video = await readFile(fixture)
    const writeVideo = async (path: string) => {
      await mkdir(join(path, '..'), { recursive: true })
      await writeFile(path, video)
    }
    for (const path of [
      ['Managed Course', '01 - Introduction', '01 - First.mp4'],
      ['Managed Course', '01 - Introduction', '02 - Second.mp4'],
      ['Managed Course', '01 - Introduction', '03 - Third.mp4'],
      ['Managed Course', '02 - Advanced', '01 - First.mp4'],
      ['Managed Course', '02 - Advanced', '02 - Other.mp4'],
      ['Other Course', '01 - Introduction', '01 - Other.mp4'],
    ]) await writeVideo(join(coursesRoot, ...path))

    const scanned = await scanCoursesDirectory({ autoFetchQuizzes: false })
    assert.deepEqual(scanned.errors, [])
    assert.equal(scanned.coursesCreated, 2)
    const course = await prisma.course.findUniqueOrThrow({ where: { slug: 'managed-course' } })
    const otherCourse = await prisma.course.findUniqueOrThrow({ where: { slug: 'other-course' } })
    const initial = await list(course.slug)
    assert.equal(initial.course.id, course.id)
    assert.equal(initial.modules.length, 2)
    const [intro, advanced] = initial.modules
    const [first, second, third] = intro.lessons
    const [advancedFirst, advancedOther] = advanced.lessons
    const foreignModule = (await list(otherCourse.slug)).modules[0]
    const foreignLesson = foreignModule.lessons[0]
    assert.deepEqual(intro.lessons.map(lesson => lesson.title), ['01 - First', '02 - Second', '03 - Third'])
    assert.equal((await listLessons(new NextRequest(url('missing-course')), context('missing-course'))).status, 404)

    const progress = await prisma.progress.create({ data: {
      courseId: course.id, moduleId: intro.id, lessonId: first.id, completed: true, position: 42,
    } })
    const bookmark = await prisma.bookmark.create({ data: {
      courseId: course.id, moduleId: intro.id, lessonId: first.id, position: 12, note: 'Keep this bookmark',
    } })
    await prisma.lessonNote.create({ data: { lessonId: first.id, content: 'Keep this personal note' } })
    const attachment = await prisma.lessonAttachment.create({ data: {
      lessonId: first.id, title: 'Personal.pdf', size: 9, data: Buffer.from('%PDF-test'),
    } })

    const upload = async (title: string, moduleId: string, beforeLessonId?: string, bytes = video, fileName = 'lecture #1 100%.mp4') => {
      const query = new URLSearchParams({ title, moduleId, fileName })
      if (beforeLessonId !== undefined) query.set('beforeLessonId', beforeLessonId)
      return addLesson(new NextRequest(`${url(course.slug)}?${query}`, {
        method: 'POST', headers: { 'Content-Type': 'video/mp4' }, body: new Uint8Array(bytes),
      }), context(course.slug))
    }
    const created = await upload('Inserted lecture', intro.id, second.id)
    assert.equal(created.status, 201, await created.clone().text())
    const { lesson: inserted } = await created.json()
    assert.equal(inserted.title, 'Inserted lecture')
    assert.deepEqual(lessonIds(await list(course.slug), intro.id), [first.id, inserted.id, second.id, third.id])
    const stored = await prisma.lesson.findUniqueOrThrow({ where: { id: inserted.id } })
    assert.equal(stored.type, 'VIDEO')
    assert.equal(stored.mimeType, 'video/mp4')
    const mediaPath = await resolveMediaPath(coursesRoot, stored.filePath)
    assert(mediaPath.startsWith(process.env.LESSON_UPLOAD_DIR! + '/'), 'Upload must live outside read-only course folders.')
    assert.deepEqual(await readFile(mediaPath), video)
    const full = await file(stored.filePath)
    assert.equal(full.status, 200)
    assert.equal(full.headers.get('Content-Type'), 'video/mp4')
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), video)
    const partial = await file(stored.filePath, 'bytes=7-30')
    assert.equal(partial.status, 206)
    assert.equal(partial.headers.get('Content-Range'), `bytes 7-30/${video.length}`)
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), video.subarray(7, 31))
    const head = await file(stored.filePath, undefined, true)
    assert.equal(head.status, 200)
    assert.equal(head.body, null)
    assert.equal(head.headers.get('Content-Length'), String(video.length))

    const automatic = await automaticThumbnail(new NextRequest(`http://localhost/api/lesson/${inserted.id}/thumbnail`), {
      params: Promise.resolve({ lessonId: inserted.id }),
    })
    assert.equal(automatic.status, 200)
    assert.equal(automatic.headers.get('Content-Type'), 'image/svg+xml')
    assert.match(await automatic.text(), /<svg/)
    const image = await sharp({ create: { width: 160, height: 90, channels: 3, background: '#f0a020' } }).png().toBuffer()
    const form = new FormData()
    form.set('image', new Blob([new Uint8Array(image)], { type: 'image/png' }), 'thumbnail.png')
    const cover = await uploadCover(new NextRequest(`http://localhost/api/lesson/${inserted.id}/cover`, {
      method: 'POST', body: form,
    }), { params: Promise.resolve({ lessonId: inserted.id }) })
    assert.equal(cover.status, 200, await cover.clone().text())
    const selectedThumbnail = (await cover.json()).thumbnail
    assert.match(selectedThumbnail, /^\/api\/lesson\/.+\/cover\?v=/)
    assert.equal((await getCover(new NextRequest(`http://localhost${selectedThumbnail}`), {
      params: Promise.resolve({ lessonId: inserted.id }),
    })).status, 200)

    assert.equal((await patch(course.slug, first.id, { title: '  Renamed first lesson  ' })).status, 200)
    assert.deepEqual(lessonIds(await list(course.slug), intro.id), [first.id, inserted.id, second.id, third.id], 'Title-only changes must keep placement.')
    assert.equal((await patch(course.slug, second.id, { moduleId: intro.id, beforeLessonId: first.id })).status, 200)
    assert.deepEqual(lessonIds(await list(course.slug), intro.id), [second.id, first.id, inserted.id, third.id])
    assert.equal((await patch(course.slug, first.id, { moduleId: advanced.id, beforeLessonId: advancedFirst.id })).status, 200)
    assert.deepEqual(lessonIds(await list(course.slug), intro.id), [second.id, inserted.id, third.id])
    assert.deepEqual(lessonIds(await list(course.slug), advanced.id), [first.id, advancedFirst.id, advancedOther.id], 'A colliding imported slug must not block a cross-module move.')
    assert.equal((await patch(course.slug, inserted.id, { moduleId: advanced.id, beforeLessonId: null })).status, 200)
    assert.deepEqual(lessonIds(await list(course.slug), advanced.id), [first.id, advancedFirst.id, advancedOther.id, inserted.id])

    const afterMove = await prisma.lesson.findUniqueOrThrow({ where: { id: first.id } })
    assert.equal(afterMove.title, 'Renamed first lesson')
    assert.equal(afterMove.moduleId, advanced.id)
    const movedProgress = await prisma.progress.findUniqueOrThrow({ where: { id: progress.id } })
    assert.equal(movedProgress.moduleId, advanced.id)
    assert.equal(movedProgress.position, 42)
    assert.equal(movedProgress.completed, true)
    assert.equal((await prisma.bookmark.findUniqueOrThrow({ where: { id: bookmark.id } })).moduleId, advanced.id)
    assert.equal((await prisma.lessonNote.findUniqueOrThrow({ where: { lessonId: first.id } })).content, 'Keep this personal note')
    assert.equal((await prisma.lessonAttachment.findUniqueOrThrow({ where: { id: attachment.id } })).lessonId, first.id)

    // Duplicate titles, insertion at the start, and default insertion at the end.
    const atStart = await upload('Inserted lecture', intro.id, second.id)
    assert.equal(atStart.status, 201, await atStart.clone().text())
    const startLesson = (await atStart.json()).lesson
    const atEnd = await upload('Inserted lecture', intro.id)
    assert.equal(atEnd.status, 201, await atEnd.clone().text())
    const endLesson = (await atEnd.json()).lesson
    assert.notEqual(startLesson.id, endLesson.id)
    assert.deepEqual(lessonIds(await list(course.slug), intro.id), [startLesson.id, second.id, third.id, endLesson.id])

    const snapshot = ordering(await list(course.slug))
    for (const invalid of [
      { title: '' },
      { moduleId: 'missing-module' },
      { moduleId: foreignModule.id },
      { moduleId: intro.id, beforeLessonId: foreignLesson.id },
      { moduleId: intro.id, beforeLessonId: advancedFirst.id },
      { moduleId: intro.id, beforeLessonId: 'missing-lesson' },
    ]) {
      const response = await patch(course.slug, second.id, invalid)
      assert(response.status >= 400 && response.status < 500, `Invalid placement/edit must be rejected: ${JSON.stringify(invalid)} (${response.status})`)
      assert.deepEqual(ordering(await list(course.slug)), snapshot, 'Rejected updates must not partially move or rename lessons.')
    }
    assert.equal((await patch(course.slug, foreignLesson.id, { title: 'Wrong course' })).status, 404)
    assert.equal((await remove(course.slug, foreignLesson.id)).status, 404)
    const uploadedFilesBeforeInvalidRequests = (await readdir(process.env.LESSON_UPLOAD_DIR!)).sort()
    for (const response of [
      await upload('', intro.id),
      await upload('Bad module', foreignModule.id),
      await upload('Bad position', intro.id, foreignLesson.id),
      await upload('Empty video', intro.id, undefined, Buffer.alloc(0)),
      await upload('Not video', intro.id, undefined, Buffer.from('not a video')),
      await upload('Unsupported file', intro.id, undefined, video, 'lecture.exe'),
    ]) assert(response.status >= 400 && response.status < 500, `Invalid upload must return a client error (${response.status}): ${await response.text()}`)
    assert.deepEqual(ordering(await list(course.slug)), snapshot)
    assert.deepEqual((await readdir(process.env.LESSON_UPLOAD_DIR!)).sort(), uploadedFilesBeforeInvalidRequests, 'Rejected uploads must not leave media behind.')

    const rescan = await scanCoursesDirectory({ autoFetchQuizzes: false })
    assert.deepEqual(rescan.errors, [])
    assert.deepEqual(ordering(await list(course.slug)), snapshot, 'Rescans must preserve chosen names, cross-module moves, and upload placement.')
    assert.equal((await prisma.lesson.findUniqueOrThrow({ where: { id: inserted.id } })).thumbnail, selectedThumbnail)
    assert.equal(await prisma.lesson.count({ where: { filePath: afterMove.filePath } }), 1, 'A rescan must not duplicate a manually moved source.')
    assert.equal((await prisma.progress.findUniqueOrThrow({ where: { id: progress.id } })).moduleId, advanced.id)

    const collidingSource = join('Managed Course', '01 - Introduction', 'Inserted lecture.mp4')
    await writeVideo(join(coursesRoot, collidingSource))
    assert.deepEqual((await scanCoursesDirectory({ autoFetchQuizzes: false })).errors, [])
    const newlyImported = await prisma.lesson.findFirstOrThrow({ where: { filePath: collidingSource } })
    assert.notEqual(newlyImported.id, startLesson.id, 'A new imported source must not overwrite an uploaded lesson with the same title/slug.')
    const withCollision = ordering(await list(course.slug))
    assert.deepEqual((await scanCoursesDirectory({ autoFetchQuizzes: false })).errors, [])
    assert.deepEqual(ordering(await list(course.slug)), withCollision)
    assert.equal(await prisma.lesson.count({ where: { filePath: collidingSource } }), 1)
    assert.equal((await prisma.lesson.findUniqueOrThrow({ where: { id: startLesson.id } })).filePath.includes('.offlineacademy-uploads/'), true)

    const removedSource = await prisma.lesson.findUniqueOrThrow({ where: { id: third.id } })
    await prisma.lessonNote.create({ data: { lessonId: third.id, content: 'Removed with this lesson' } })
    await prisma.progress.create({ data: { courseId: course.id, moduleId: intro.id, lessonId: third.id, position: 3 } })
    assert.equal((await remove(course.slug, third.id)).status, 200)
    assert.equal(await prisma.lesson.findUnique({ where: { id: third.id } }), null)
    assert.equal(await prisma.lessonNote.count({ where: { lessonId: third.id } }), 0)
    assert.equal(await prisma.progress.count({ where: { lessonId: third.id } }), 0)
    assert((await stat(join(coursesRoot, removedSource.filePath))).isFile(), 'Removing an imported lesson must retain its original media.')
    assert.deepEqual((await scanCoursesDirectory({ autoFetchQuizzes: false })).errors, [])
    assert.equal(await prisma.lesson.count({ where: { filePath: removedSource.filePath } }), 0, 'Removed imported lessons must stay removed after a scan.')

    assert.equal((await remove(course.slug, inserted.id)).status, 200)
    assert.equal(await prisma.lessonCover.count({ where: { lessonId: inserted.id } }), 0)
    assert.equal((await file(stored.filePath)).status, 404, 'Owned uploads must be cleaned up after removal.')
    await assert.rejects(() => resolveMediaPath(coursesRoot, stored.filePath))
    assert.deepEqual((await scanCoursesDirectory({ autoFetchQuizzes: false })).errors, [])
    assert.equal(await prisma.lesson.count({ where: { id: inserted.id } }), 0)
    assert.equal(await prisma.lesson.count({ where: { id: startLesson.id } }), 1, 'Removing one uploaded lesson must retain other uploads.')

    // A valid insertion point can disappear while a large lecture is uploading.
    // Read on demand so removal happens after the API's initial placement check.
    const beforeStaleUpload = await readdir(process.env.LESSON_UPLOAD_DIR!)
    const staleQuery = new URLSearchParams({ title: 'Stale placement', moduleId: intro.id, beforeLessonId: endLesson.id, fileName: 'stale.mp4' })
    const staleBody = new ReadableStream<Uint8Array>({
      async pull(controller) {
        assert.equal((await remove(course.slug, endLesson.id)).status, 200)
        controller.enqueue(new Uint8Array(video))
        controller.close()
      },
    }, { highWaterMark: 0 })
    const staleResponse = await addLesson(new NextRequest(`${url(course.slug)}?${staleQuery}`, {
      method: 'POST', headers: { 'Content-Type': 'video/mp4' }, body: staleBody,
      // Node requires duplex for a streaming request body.
      ...({ duplex: 'half' } as {}),
    }), context(course.slug))
    assert.equal(staleResponse.status, 409, await staleResponse.clone().text())
    assert.equal(await prisma.lesson.count({ where: { title: 'Stale placement' } }), 0)
    assert.equal((await readdir(process.env.LESSON_UPLOAD_DIR!)).length, beforeStaleUpload.length - 1, 'Failed stale insertion must remove its upload, alongside the removed target upload.')

    // Cached quizzes use a separate scan path and must respect the same settings.
    const quizCachePath = join(coursesRoot, 'Managed Course', '02 - Advanced', 'quiz_cache.json')
    await writeFile(quizCachePath, JSON.stringify({
      version: 1, source: 'the-trivia-api', topic: 'Advanced', title: 'Advanced quiz', description: 'Practice',
      fetchedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      questions: [{ id: 'q1', prompt: 'Choose A', options: ['A', 'B'], answerIndex: 0 }],
    }))
    assert.deepEqual((await scanCoursesDirectory({ autoFetchQuizzes: false })).errors, [])
    const quiz = await prisma.lesson.findFirstOrThrow({ where: { module: { courseId: course.id }, type: 'QUIZ' } })
    const destinationQuizPath = join(coursesRoot, 'Managed Course', '01 - Introduction', 'quiz_cache.json')
    const destinationQuiz = JSON.stringify({
      version: 1, source: 'the-trivia-api', topic: 'Introduction', title: 'Different destination quiz', description: 'Destination',
      fetchedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      questions: [{ id: 'destination-q', prompt: 'Choose B', options: ['A', 'B'], answerIndex: 1 }],
    })
    await writeFile(destinationQuizPath, destinationQuiz)
    assert.equal((await patch(course.slug, quiz.id, { title: 'Renamed practice', moduleId: intro.id, beforeLessonId: second.id })).status, 200)
    for (const invalidParent of [quiz.id, foreignLesson.id, 'missing-lesson']) {
      assert.equal((await patch(course.slug, quiz.id, { parentLessonId: invalidParent })).status, 400)
    }
    assert.equal((await patch(course.slug, second.id, { parentLessonId: advancedFirst.id })).status, 400)
    assert.equal((await patch(course.slug, quiz.id, { parentLessonId: advancedFirst.id })).status, 200)
    const quizSnapshot = ordering(await list(course.slug))
    const checkMovedQuizPlayback = async () => {
      const moved = await prisma.lesson.findUniqueOrThrow({ where: { id: quiz.id }, include: { module: { include: { course: true } } } })
      assert.equal(moved.parentLessonId, advancedFirst.id)
      const groups = groupCourseLessons((await list(course.slug)).modules).flatMap(module => module.lessonGroups)
      assert.ok(!groups.some(group => group.lesson.id === quiz.id))
      assert.deepEqual(groups.find(group => group.lesson.id === advancedFirst.id)?.activities.map(lesson => lesson.id), [quiz.id])
      const watchContent = await ensureLessonQuizCache(moved, { source: 'the-trivia-api' })
      assert.equal(watchContent?.quiz.questions[0].id, 'q1', 'The watch page loader must use the moved lesson’s original source cache.')
      assert.equal(watchContent?.cachePath, quizCachePath)
      const response = await getLessonQuiz(new NextRequest('http://localhost/api/quiz', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lessonId: quiz.id }),
      }))
      assert.equal(response.status, 200, `Moved quizzes must remain playable even in an introduction module: ${await response.clone().text()}`)
      const result = await response.json()
      assert.equal(result.quiz.title, 'Advanced quiz')
      assert.equal(result.quiz.questions[0].id, 'q1', 'Playback must use the original source quiz, not the destination module cache.')
      assert.equal(result.lesson?.id, quiz.id)
      assert.equal(await readFile(destinationQuizPath, 'utf8'), destinationQuiz, 'Playing a moved quiz must not overwrite the destination cache.')
      assert.deepEqual(ordering(await list(course.slug)), quizSnapshot, 'Loading quiz content must preserve the chosen title and placement.')
    }
    await checkMovedQuizPlayback()
    assert.deepEqual((await scanCoursesDirectory({ autoFetchQuizzes: false })).errors, [])
    assert.deepEqual(ordering(await list(course.slug)), quizSnapshot, 'Quiz scan and intro-module cleanup must preserve a manually moved/renamed quiz.')
    await checkMovedQuizPlayback()
    assert.equal((await patch(course.slug, quiz.id, { parentLessonId: null })).status, 200)
    assert.equal((await patch(course.slug, quiz.id, { parentLessonId: second.id })).status, 200)
    assert.equal((await remove(course.slug, second.id)).status, 200)
    assert.equal((await prisma.lesson.findUniqueOrThrow({ where: { id: quiz.id } })).parentLessonId, null)
    assert.equal((await remove(course.slug, quiz.id)).status, 200)
    assert((await stat(quizCachePath)).isFile())
    assert.deepEqual((await scanCoursesDirectory({ autoFetchQuizzes: false })).errors, [])
    assert.equal(await prisma.lesson.count({ where: { module: { courseId: course.id }, type: 'QUIZ' } }), 0, 'Removed cached quizzes must stay removed.')

    await prisma.course.update({ where: { id: course.id }, data: { hidden: true } })
    assert.equal((await listLessons(new NextRequest(url(course.slug)), context(course.slug))).status, 404)
    assert.equal((await patch(course.slug, first.id, { title: 'Hidden' })).status, 404)
    assert.equal((await remove(course.slug, first.id)).status, 404)
    assert.equal((await upload('Hidden upload', intro.id)).status, 404)

    // An empty course can receive its first lesson, including on read-only imports.
    const emptyPath = join(coursesRoot, 'Upload Only Course')
    await mkdir(emptyPath)
    const empty = await prisma.course.create({ data: { name: 'Upload Only Course', slug: 'upload-only-course', path: emptyPath } })
    const emptyQuery = new URLSearchParams({ title: 'First uploaded lesson', fileName: 'first.mp4' })
    const firstUpload = await addLesson(new NextRequest(`${url(empty.slug)}?${emptyQuery}`, {
      method: 'POST', headers: { 'Content-Type': 'video/mp4' }, body: new Uint8Array(video),
    }), context(empty.slug))
    assert.equal(firstUpload.status, 201, await firstUpload.clone().text())
    const firstUploadId = (await firstUpload.json()).lesson.id
    assert.deepEqual((await scanCoursesDirectory({ autoFetchQuizzes: false })).errors, [])
    assert.equal((await list(empty.slug)).modules[0].lessons[0].id, firstUploadId, 'Scanning an empty source folder must retain uploaded lessons and their course.')

    const emptyCourseUpload = await prisma.lesson.findUniqueOrThrow({ where: { id: firstUploadId } })
    const uploadOnlyProgress = await prisma.progress.create({ data: {
      courseId: empty.id, moduleId: emptyCourseUpload.moduleId, lessonId: firstUploadId, position: 17, completed: true,
    } })
    await rm(emptyPath, { recursive: true })
    assert.deepEqual((await scanCoursesDirectory({ autoFetchQuizzes: false })).errors, [])
    assert.equal((await list(empty.slug)).modules[0].lessons[0].id, firstUploadId, 'A missing source folder must not delete a course containing persistent uploaded lessons.')
    assert.equal((await prisma.progress.findUniqueOrThrow({ where: { id: uploadOnlyProgress.id } })).position, 17)
    assert.equal((await prisma.progress.findUniqueOrThrow({ where: { id: uploadOnlyProgress.id } })).completed, true)
    const emptyCourseMedia = await resolveMediaPath(coursesRoot, emptyCourseUpload.filePath)
    const unrelatedUpload = await prisma.lesson.findUniqueOrThrow({ where: { id: startLesson.id } })
    const unrelatedMedia = await resolveMediaPath(coursesRoot, unrelatedUpload.filePath)
    const removeScope = (scope: string) => removeCourse(new NextRequest(`http://localhost/api/courses/${empty.slug}?scope=${scope}`, {
      method: 'DELETE',
    }), context(empty.slug))
    const libraryRemoval = await removeScope('library')
    assert.equal(libraryRemoval.status, 200, await libraryRemoval.clone().text())
    assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: empty.id } })).hidden, true)
    assert((await stat(emptyCourseMedia)).isFile(), 'Removing a course from the library must keep its uploaded lessons on disk.')
    const diskRemoval = await removeScope('disk')
    assert.equal(diskRemoval.status, 200, await diskRemoval.clone().text())
    assert.equal(await prisma.course.findUnique({ where: { id: empty.id } }), null)
    assert.equal(await prisma.setting.findUnique({ where: { key: `courseLessons:${empty.id}` } }), null)
    await assert.rejects(() => stat(emptyPath), { code: 'ENOENT' })
    await assert.rejects(() => stat(emptyCourseMedia), { code: 'ENOENT' })
    assert((await stat(unrelatedMedia)).isFile(), 'Deleting a course from disk must keep uploads belonging to another course.')

    console.log('Course lesson verification passed: streamed uploads, exact insertion, duplicate titles, automatic/custom thumbnails, ranged playback, safe edits/moves, learning history, rescan persistence, quiz source playback, lesson/course removals, validation and hidden courses.')
  } finally {
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(directory, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => prisma.$disconnect())
