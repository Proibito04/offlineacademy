import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { GET as getCourseCover, POST as saveCourseCover, DELETE as resetCourseCover } from '@/app/api/courses/[slug]/cover/route'
import { GET as getLessonCover, POST as saveLessonCover, DELETE as resetLessonCover } from '@/app/api/lesson/[lessonId]/cover/route'
import { GET as getAutomaticThumbnail } from '@/app/api/lesson/[lessonId]/thumbnail/route'
import { GET as listCourses } from '@/app/api/courses/route'
import { COVER_STYLES, generateCourseCoverSvg, getDefaultCoverOptions } from '@/lib/course-cover'
import { lessonThumbnailUrl } from '@/lib/course-file-url'
import { defaultLessonThumbnailUrl, getLessonThumbnailUrl } from '@/lib/lesson-thumbnail'
import { scanCoursesDirectory } from '@/lib/scanner'

async function main() {
  assert.equal(await prisma.course.count(), 0, 'Run this verification against an empty, disposable database.')
  const root = await mkdtemp(join(tmpdir(), 'offlineacademy-cover-test-'))
  const name = `Cover verification ${root.split('-').pop()}`
  const slug = name.toLowerCase().replace(/ /g, '-')
  const path = join(root, name)
  const originalRoot = process.env.COURSES_ROOT
  const courseContext = { params: Promise.resolve({ slug }) }
  const image = await sharp({ create: { width: 300, height: 500, channels: 3, background: '#22bb88' } }).png().toBuffer()
  const request = (url: string, body?: unknown) => new NextRequest(`http://localhost${url}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const upload = (url: string, data = image, type = 'image/png') => {
    const form = new FormData()
    form.append('image', new Blob([new Uint8Array(data)], { type }), 'cover.png')
    return new NextRequest(`http://localhost${url}`, { method: 'POST', body: form })
  }
  let courseId: string | undefined
  try {
    process.env.COURSES_ROOT = root
    await mkdir(join(path, '01 - Lessons'), { recursive: true })
    const originalImage = await sharp({ create: { width: 300, height: 500, channels: 3, background: '#3344cc' } }).png().toBuffer()
    await writeFile(join(path, 'cover.png'), originalImage)
    await writeFile(join(path, '01 - Lessons', '01 - Lesson.mp4'), '')
    assert.deepEqual((await scanCoursesDirectory({ skipVideoMetadata: true, autoFetchQuizzes: false })).errors, [])
    const course = await prisma.course.findUniqueOrThrow({ where: { slug } })
    courseId = course.id
    const lesson = await prisma.lesson.findFirstOrThrow({ where: { module: { courseId } } })
    const lessonContext = { params: Promise.resolve({ lessonId: lesson.id }) }
    const courseUrl = `/api/courses/${slug}/cover`
    const lessonUrl = `/api/lesson/${lesson.id}/cover`

    const automaticUrl = defaultLessonThumbnailUrl(lesson, course)
    const automatic = await getAutomaticThumbnail(request(automaticUrl), lessonContext)
    assert.equal(automatic.status, 200)
    assert.equal(automatic.headers.get('content-type'), 'image/svg+xml')
    assert.ok(automatic.headers.get('content-security-policy')?.includes('img-src data:'))
    const automaticSvg = await automatic.text()
    assert.ok(automaticSvg.includes('Lesson 01 · Video'), 'Automatic cover must identify the lesson number and content type')
    await sharp(Buffer.from(automaticSvg)).png().toBuffer()
    assert.equal((await prisma.lesson.findUniqueOrThrow({ where: { id: lesson.id } })).thumbnail, null, 'Generating a default must not create a custom override')

    // Covers must not need write access to the original course folder.
    await chmod(path, 0o555)
    const saved = await saveCourseCover(upload(courseUrl), courseContext)
    assert.equal(saved.status, 200)
    const { thumbnail } = await saved.json()
    const updatedCourse = { ...course, thumbnail }
    assert.notEqual(defaultLessonThumbnailUrl(lesson, updatedCourse), automaticUrl, 'A new course cover must refresh the lesson image URL')
    const inherited = await getAutomaticThumbnail(request(automaticUrl), lessonContext)
    const inheritedSvg = await inherited.text()
    const courseImage = await prisma.courseCover.findUniqueOrThrow({ where: { courseId: course.id } })
    assert.ok(inheritedSvg.includes(`data:image/webp;base64,${courseImage.data.toString('base64')}`), 'Automatic thumbnails must embed the actual uploaded course cover')
    assert.notEqual(inherited.headers.get('etag'), automatic.headers.get('etag'))
    const thumbnailConditional = new NextRequest(`http://localhost${automaticUrl}`, { headers: { 'If-None-Match': inherited.headers.get('etag')! } })
    assert.equal((await getAutomaticThumbnail(thumbnailConditional, lessonContext)).status, 304)
    for (const [index, type] of Array.from(['AUDIO', 'PDF', 'HTML', 'IMAGE', 'QUIZ', 'OTHER'].entries())) {
      await prisma.lesson.update({ where: { id: lesson.id }, data: { type, order: index + 1 } })
      const typeSvg = await (await getAutomaticThumbnail(request(automaticUrl), lessonContext)).text()
      assert.ok(typeSvg.includes(`Lesson ${String(index + 2).padStart(2, '0')}`))
      await sharp(Buffer.from(typeSvg)).png().toBuffer()
    }
    await prisma.lesson.update({ where: { id: lesson.id }, data: { type: lesson.type, order: lesson.order } })
    const served = await getCourseCover(request(thumbnail), courseContext)
    assert.equal(served.status, 200)
    assert.equal(served.headers.get('content-type'), 'image/webp')
    const metadata = await sharp(Buffer.from(await served.arrayBuffer())).metadata()
    assert.equal(metadata.width, 1280)
    assert.equal(metadata.height, 720)
    const conditional = new NextRequest(`http://localhost${thumbnail}`, { headers: { 'If-None-Match': served.headers.get('etag')! } })
    assert.equal((await getCourseCover(conditional, courseContext)).status, 304)
    const listed = await (await listCourses(request('/api/courses'))).json()
    assert.equal(listed.courses[0].thumbnail, thumbnail, 'Library API must retain the saved cover')

    const lessonSaved = await saveLessonCover(upload(lessonUrl), lessonContext)
    assert.equal(lessonSaved.status, 200)
    const lessonThumbnail = (await lessonSaved.json()).thumbnail
    assert.equal(getLessonThumbnailUrl({ ...lesson, thumbnail: lessonThumbnail }, updatedCourse), lessonThumbnail, 'Custom lesson images must take priority over automatic thumbnails')
    assert.equal(lessonThumbnailUrl(lessonThumbnail), lessonThumbnail, 'API cover URLs must not become file URLs')
    assert.equal(lessonThumbnailUrl('Course/a #1.jpg'), '/api/files/Course/a%20%231.jpg')
    assert.equal((await getLessonCover(request(lessonThumbnail), lessonContext)).status, 200)

    await scanCoursesDirectory({ skipVideoMetadata: true, autoFetchQuizzes: false })
    assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: courseId } })).thumbnail, thumbnail, 'Rescans must retain custom course covers')
    assert.equal((await prisma.lesson.findUniqueOrThrow({ where: { id: lesson.id } })).thumbnail, lessonThumbnail, 'Rescans must retain custom lesson covers')

    for (const style of COVER_STYLES) {
      const options = { ...getDefaultCoverOptions('Réseaux & sécurité'), style: style.value }
      const svg = generateCourseCoverSvg('Réseaux & sécurité <script>alert(1)</script>', options)
      assert.ok(!svg.includes('<script>'), 'Generated text must be XML-escaped')
      await sharp(Buffer.from(svg)).png().toBuffer()
      const generated = await saveCourseCover(request(courseUrl, { action: 'generate', title: 'Réseaux & sécurité', ...options }), courseContext)
      assert.equal(generated.status, 200)
      const cover = await getCourseCover(request((await generated.json()).thumbnail), courseContext)
      assert.equal(cover.headers.get('content-type'), 'image/svg+xml')
      const inheritedVector = await getAutomaticThumbnail(request(automaticUrl), lessonContext)
      assert.ok((await inheritedVector.text()).includes('data:image/svg+xml;base64,'), 'Illustrated course covers must be retained in lesson thumbnails')
    }

    assert.equal((await saveCourseCover(request(courseUrl, { action: 'generate', style: 'invalid' }), courseContext)).status, 400)
    assert.equal((await saveLessonCover(upload(lessonUrl, Buffer.from('not an image')), lessonContext)).status, 400)
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>')
    assert.equal((await saveCourseCover(upload(courseUrl, svg, 'image/svg+xml'), courseContext)).status, 415)
    const oversized = new NextRequest(`http://localhost${courseUrl}`, { method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=test', 'Content-Length': String(12 * 1024 * 1024) }, body: 'x' })
    assert.equal((await saveCourseCover(oversized, courseContext)).status, 413)

    await prisma.course.update({ where: { id: courseId }, data: { hidden: true } })
    assert.equal((await getCourseCover(request(courseUrl), courseContext)).status, 404)
    assert.equal((await getAutomaticThumbnail(request(automaticUrl), lessonContext)).status, 404)
    assert.equal((await saveLessonCover(upload(lessonUrl), lessonContext)).status, 404)
    await prisma.course.update({ where: { id: courseId }, data: { hidden: false } })

    assert.equal((await resetCourseCover(request(courseUrl), courseContext)).status, 200)
    assert.equal((await resetLessonCover(request(lessonUrl), lessonContext)).status, 200)
    assert.equal((await getCourseCover(request(courseUrl), courseContext)).status, 404)
    assert.equal((await getLessonCover(request(lessonUrl), lessonContext)).status, 404)
    assert.equal((await prisma.lesson.findUniqueOrThrow({ where: { id: lesson.id } })).thumbnail, null)
    assert.equal(getLessonThumbnailUrl(lesson, updatedCourse), defaultLessonThumbnailUrl(lesson, updatedCourse))
    assert.equal((await getAutomaticThumbnail(request(automaticUrl), lessonContext)).status, 200, 'Resetting must restore the automatic numbered thumbnail')
    await saveCourseCover(upload(courseUrl), courseContext)
    await saveLessonCover(upload(lessonUrl), lessonContext)
    await prisma.course.delete({ where: { id: courseId } })
    assert.equal(await prisma.courseCover.count(), 0, 'Deleting a course must remove its stored cover')
    assert.equal(await prisma.lessonCover.count(), 0, 'Deleting a course must remove its lesson covers')
    console.log('Cover verification passed: upload, crop, generate, caching, rescans, validation, hidden courses, reset and cascade cleanup.')
  } finally {
    if (courseId) await prisma.course.deleteMany({ where: { id: courseId } })
    if (originalRoot === undefined) delete process.env.COURSES_ROOT
    else process.env.COURSES_ROOT = originalRoot
    await chmod(path, 0o755).catch(() => {})
    await rm(root, { recursive: true, force: true })
    await rm(join(process.cwd(), 'public', 'thumbnails', 'courses', `${slug}-thumb.png`), { force: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => prisma.$disconnect())
