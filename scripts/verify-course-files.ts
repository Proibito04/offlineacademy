import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { GET as listFiles, POST as uploadFile } from '@/app/api/courses/[slug]/files/route'
import { GET as getFile, DELETE as deleteFile } from '@/app/api/courses/[slug]/files/[fileId]/route'
import { PUT as linkFile, DELETE as unlinkFile } from '@/app/api/courses/[slug]/files/[fileId]/lessons/[lessonId]/route'
import { GET as listAttachments } from '@/app/api/lesson/[lessonId]/attachments/route'
import { MAX_COURSE_FILE_BYTES } from '@/lib/course-file-types'
import { saveImportedLesson } from '@/lib/lesson-import'
import { prisma } from '@/lib/prisma'
import { scanCoursesDirectory } from '@/lib/scanner'

const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n')
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0uUAAAAASUVORK5CYII=', 'base64')
const context = <T>(params: T) => ({ params: Promise.resolve(params) })
const request = (path: string) => new NextRequest(`http://localhost${path}`)
const scan = () => scanCoursesDirectory({ skipVideoMetadata: true, autoFetchQuizzes: false })

function upload(path: string, title: string, bytes: Buffer, lessonId?: string) {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(bytes)]), title)
  if (lessonId) form.append('lessonId', lessonId)
  return new NextRequest(`http://localhost${path}`, { method: 'POST', body: form })
}

async function main() {
  assert.equal(await prisma.course.count(), 0, 'Use an empty, disposable database.')
  const root = await mkdtemp(join(tmpdir(), 'offlineacademy-course-files-'))
  const previousRoot = process.env.COURSES_ROOT
  const coursesRoot = join(root, 'courses')
  const coursePath = join(coursesRoot, 'File Library')
  process.env.COURSES_ROOT = coursesRoot

  try {
    const directory = join(coursePath, '01 - Lessons')
    const otherDirectory = join(coursesRoot, 'Other course', '01 - Lessons')
    await mkdir(directory, { recursive: true })
    await mkdir(otherDirectory, { recursive: true })
    await writeFile(join(directory, '01 - Lecture.mp4'), '')
    await writeFile(join(directory, '02 - Workshop.mp4'), '')
    await writeFile(join(otherDirectory, '01 - Elsewhere.mp4'), '')
    assert.deepEqual((await scan()).errors, [])
    const course = await prisma.course.findUniqueOrThrow({ where: { slug: 'file-library' }, include: { modules: { include: { lessons: { orderBy: { order: 'asc' } } } } } })
    const otherLesson = await prisma.lesson.findFirstOrThrow({ where: { module: { course: { slug: 'other-course' } } } })
    const [lecture, workshop] = course.modules[0].lessons
    const path = `/api/courses/${course.slug}/files`
    const courseContext = context({ slug: course.slug })
    const uploadResult = await uploadFile(upload(path, 'Résumé.pdf', pdf, lecture.id), courseContext)
    assert.equal(uploadResult.status, 201)
    const { file } = await uploadResult.json()
    assert.equal(file.title, 'Résumé.pdf')
    assert.equal(file.size, pdf.length)
    assert.equal(file.data, undefined)
    assert.deepEqual(file.links, [{ lessonId: lecture.id }])
    const filePath = `${path}/${file.id}`
    const fileContext = context({ slug: course.slug, fileId: file.id })
    const workshopLink = context({ slug: course.slug, fileId: file.id, lessonId: workshop.id })
    const otherLink = context({ slug: course.slug, fileId: file.id, lessonId: otherLesson.id })
    const attachments = async (lessonId: string) => (await listAttachments(request('/'), context({ lessonId }))).json()
    const library = async () => (await (await listFiles(request(path), courseContext)).json()).files

    const preview = await getFile(request(filePath), fileContext)
    assert.match(preview.headers.get('content-disposition')!, /^inline;.*filename\*=UTF-8''R%C3%A9sum%C3%A9\.pdf$/)
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), pdf)
    assert.match((await getFile(request(`${filePath}?download=1`), fileContext)).headers.get('content-disposition')!, /^attachment;/)
    assert.equal((await getFile(request(filePath), context({ slug: 'other-course', fileId: file.id }))).status, 404)
    assert.equal((await linkFile(request('/'), otherLink)).status, 404)
    assert.equal((await uploadFile(upload(path, 'Cross-course.pdf', pdf, otherLesson.id), courseContext)).status, 404)
    assert.equal((await library()).length, 1)

    for (const result of await Promise.all([
      uploadFile(upload(path, 'Résumé.pdf', pdf, lecture.id), courseContext),
      uploadFile(upload(path, 'Résumé.pdf', pdf, workshop.id), courseContext),
    ])) {
      assert.equal(result.status, 201)
      assert.equal((await result.json()).file.id, file.id)
    }
    assert.equal((await linkFile(request('/'), workshopLink)).status, 200)
    assert.deepEqual((await library())[0].links.map((link: { lessonId: string }) => link.lessonId).sort(), [lecture.id, workshop.id].sort())
    assert.equal((await attachments(lecture.id)).courseFiles[0].id, file.id)
    assert.equal((await attachments(workshop.id)).courseFiles[0].id, file.id)
    assert.equal((await unlinkFile(request('/'), workshopLink)).status, 200)
    assert.equal((await unlinkFile(request('/'), workshopLink)).status, 200)
    assert.deepEqual(await attachments(workshop.id), { items: [] })
    assert.equal((await attachments(lecture.id)).courseFiles[0].id, file.id)

    assert.equal((await uploadFile(upload(path, 'Unsupported.html', Buffer.from('<p>Text</p>')), courseContext)).status, 415)
    assert.equal((await uploadFile(upload(path, 'Invalid.png', pdf), courseContext)).status, 415)
    assert.equal((await uploadFile(upload(path, 'Empty.txt', Buffer.alloc(0)), courseContext)).status, 400)
    const oversized = new NextRequest(`http://localhost${path}`, {
      method: 'POST', body: 'x', headers: { 'Content-Type': 'multipart/form-data; boundary=example', 'Content-Length': String(MAX_COURSE_FILE_BYTES + 100_000) },
    })
    assert.equal((await uploadFile(oversized, courseContext)).status, 413)
    for (const [title, bytes, disposition] of [['Notes.txt', Buffer.from('Résumé'), 'attachment'], ['Diagram.png', png, 'inline']] as const) {
      const { file: item } = await (await uploadFile(upload(path, title, bytes), courseContext)).json()
      assert.ok(item?.id, `${title} must upload successfully`)
      const response = await getFile(request('/'), context({ slug: course.slug, fileId: item.id }))
      assert.match(response.headers.get('content-disposition')!, new RegExp(`^${disposition};`))
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
    }

    const duplicate = await prisma.lesson.create({ data: {
      moduleId: lecture.moduleId, title: 'Duplicate', slug: 'duplicate', filePath: lecture.filePath, fileName: lecture.fileName, mimeType: lecture.mimeType,
    } })
    await linkFile(request('/'), context({ slug: course.slug, fileId: file.id, lessonId: duplicate.id }))
    const note = (await library()).find((item: { title: string }) => item.title === 'Notes.txt')
    await linkFile(request('/'), context({ slug: course.slug, fileId: note.id, lessonId: duplicate.id }))
    const reconciled = await saveImportedLesson(course.id, {
      moduleId: lecture.moduleId, title: lecture.title, slug: lecture.slug, filePath: lecture.filePath, fileName: lecture.fileName, mimeType: lecture.mimeType,
    })
    assert.equal(reconciled.lesson.id, lecture.id)
    assert.deepEqual((await attachments(lecture.id)).courseFiles.map((item: { id: string }) => item.id).sort(), [file.id, note.id].sort())

    assert.deepEqual((await scan()).errors, [])
    await rename(coursePath, join(root, 'missing-mount'))
    assert.deepEqual((await scan()).errors, [])
    assert.equal((await library()).length, 3)
    assert.equal((await attachments(lecture.id)).courseFiles.length, 2)
    await prisma.course.update({ where: { id: course.id }, data: { hidden: true } })
    assert.equal((await listFiles(request(path), courseContext)).status, 404)
    assert.equal((await getFile(request(filePath), fileContext)).status, 404)
    assert.equal((await linkFile(request('/'), workshopLink)).status, 404)
    await prisma.course.update({ where: { id: course.id }, data: { hidden: false } })
    await prisma.lesson.delete({ where: { id: lecture.id } })
    assert.deepEqual((await library()).find((item: { id: string }) => item.id === file.id).links, [])
    assert.equal((await linkFile(request('/'), workshopLink)).status, 200)
    assert.equal((await deleteFile(request(filePath), fileContext)).status, 200)
    assert.deepEqual(await attachments(workshop.id), { items: [] })
    assert.equal((await getFile(request(filePath), fileContext)).status, 404)
    console.log('Course Files verification passed.')
  } finally {
    await prisma.course.deleteMany()
    await prisma.$disconnect()
    if (previousRoot === undefined) delete process.env.COURSES_ROOT
    else process.env.COURSES_ROOT = previousRoot
    await rm(root, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
