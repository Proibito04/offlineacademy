import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { scanCoursesDirectory } from '@/lib/scanner'
import { saveImportedLesson } from '@/lib/lesson-import'
import { MAX_LESSON_PDF_BYTES, pdfContentDisposition } from '@/lib/lesson-personal-materials'
import { GET as getNote, PUT as saveNote } from '@/app/api/lesson/[lessonId]/notes/route'
import { GET as listAttachments, POST as uploadAttachment } from '@/app/api/lesson/[lessonId]/attachments/route'
import { GET as getAttachment, DELETE as deleteAttachment } from '@/app/api/lesson/[lessonId]/attachments/[attachmentId]/route'

const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n')
const request = (url: string, body?: unknown) => new NextRequest(`http://localhost${url}`, body === undefined ? {} : {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const upload = (url: string, data = pdf, name = 'Notes.pdf', type = 'application/pdf') => {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(data)], { type }), name)
  return new NextRequest(`http://localhost${url}`, { method: 'POST', body: form })
}

async function main() {
  assert.equal(await prisma.course.count(), 0, 'Use an empty, disposable database.')
  const root = await mkdtemp(join(tmpdir(), 'offlineacademy-lesson-materials-'))
  const originalRoot = process.env.COURSES_ROOT
  const directory = join(root, 'Lesson Materials', '01 - Lessons')
  let courseId: string | undefined
  try {
    process.env.COURSES_ROOT = root
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, '01 - Introduction.mp4'), '')
    await writeFile(join(directory, '02 - Reference.pdf'), pdf)
    const scan = () => scanCoursesDirectory({ skipVideoMetadata: true, autoFetchQuizzes: false })
    assert.deepEqual((await scan()).errors, [])
    const course = await prisma.course.findFirstOrThrow()
    courseId = course.id
    const lesson = await prisma.lesson.findFirstOrThrow({ where: { type: 'VIDEO' } })
    const reading = await prisma.lesson.findFirstOrThrow({ where: { type: 'PDF' } })
    const context = { params: Promise.resolve({ lessonId: lesson.id }) }
    const readingContext = { params: Promise.resolve({ lessonId: reading.id }) }
    const notesUrl = `/api/lesson/${lesson.id}/notes`
    const attachmentsUrl = `/api/lesson/${lesson.id}/attachments`
    assert.equal((await getNote(request(notesUrl), context)).headers.get('Cache-Control'), 'no-store')
    assert.deepEqual(await (await getNote(request(notesUrl), context)).json(), { content: '' })
    assert.deepEqual(await (await listAttachments(request(attachmentsUrl), context)).json(), { items: [] })

    // Original media folders never need write access for personal materials.
    await chmod(directory, 0o555)
    const content = 'First note.\nUne leçon importante. 📖 <script>plain text</script>'
    const saved = await saveNote(request(notesUrl, { content }), context)
    assert.equal(saved.status, 200)
    assert.equal((await saved.json()).content, content)
    assert.equal((await (await getNote(request(notesUrl), context)).json()).content, content)
    assert.equal((await saveNote(request(notesUrl, { content: 'Updated lesson note' }), context)).status, 200)
    assert.equal((await (await getNote(request(notesUrl), context)).json()).content, 'Updated lesson note')
    assert.equal((await saveNote(request(`/api/lesson/${reading.id}/notes`, { content: 'Reading note' }), readingContext)).status, 200, 'Every lesson type supports notes')
    assert.equal((await (await getNote(request(notesUrl), context)).json()).content, 'Updated lesson note', 'Notes must stay isolated by lesson')

    const uploaded = await uploadAttachment(upload(attachmentsUrl, pdf, 'Résumé 日本語 notes.pdf'), context)
    assert.equal(uploaded.status, 201)
    const { attachment } = await uploaded.json()
    assert.equal(attachment.size, pdf.byteLength)
    assert.equal(attachment.title, 'Résumé 日本語 notes.pdf')
    assert.ok(attachment.createdAt)
    assert.equal(attachment.data, undefined, 'Metadata must never include PDF bytes')
    const attachmentUrl = `${attachmentsUrl}/${attachment.id}`
    const attachmentContext = { params: Promise.resolve({ lessonId: lesson.id, attachmentId: attachment.id }) }
    const listed = await (await listAttachments(request(attachmentsUrl), context)).json()
    assert.equal(listed.items.length, 1)
    assert.equal(listed.items[0].id, attachment.id)
    const served = await getAttachment(request(attachmentUrl), attachmentContext)
    assert.equal(served.status, 200)
    assert.equal(served.headers.get('content-type'), 'application/pdf')
    assert.equal(served.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(served.headers.get('cache-control'), 'private, no-store')
    assert.equal(served.headers.get('content-length'), String(pdf.byteLength))
    assert.ok(served.headers.get('content-disposition')!.startsWith('inline;'))
    assert.ok(served.headers.get('content-disposition')!.includes("filename*=UTF-8''R%C3%A9sum%C3%A9"))
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), pdf)
    const downloaded = await getAttachment(request(`${attachmentUrl}?download=1`), attachmentContext)
    assert.ok(downloaded.headers.get('content-disposition')!.startsWith('attachment;'))
    assert.equal((await uploadAttachment(upload(`/api/lesson/${reading.id}/attachments`), readingContext)).status, 201, 'Every lesson type supports PDFs')
    const longNameUpload = await uploadAttachment(upload(attachmentsUrl, pdf, `x${'😀'.repeat(121)}.pdf`), context)
    assert.equal(longNameUpload.status, 201)
    const { attachment: longNameAttachment } = await longNameUpload.json()
    assert.equal(Array.from(longNameAttachment.title).length, 126)
    assert.equal((await getAttachment(request(`${attachmentsUrl}/${longNameAttachment.id}`), { params: Promise.resolve({ lessonId: lesson.id, attachmentId: longNameAttachment.id }) })).status, 200, 'Long Unicode filenames must remain valid when served')

    await prisma.$disconnect()
    assert.equal((await (await getNote(request(notesUrl), context)).json()).content, 'Updated lesson note', 'Saved notes must survive a database reconnection')
    assert.deepEqual(Buffer.from(await (await getAttachment(request(attachmentUrl), attachmentContext)).arrayBuffer()), pdf, 'PDF bytes must survive a database reconnection')
    assert.deepEqual((await scan()).errors, [])
    assert.equal((await (await getNote(request(notesUrl), context)).json()).content, 'Updated lesson note', 'Notes must survive a rescan')
    assert.ok((await (await listAttachments(request(attachmentsUrl), context)).json()).items.some((item: { id: string }) => item.id === attachment.id), 'Uploaded PDFs must survive resource refreshes')

    // Introductory videos skip generated quizzes, but previously saved personal
    // materials on an older quiz lesson still belong to the learner.
    const introQuiz = await prisma.lesson.create({ data: {
      moduleId: lesson.moduleId, title: 'Old introductory quiz', slug: 'quiz', type: 'QUIZ',
      filePath: 'intro-quiz.json', fileName: 'intro-quiz.json', mimeType: 'application/json',
      attachments: { create: { title: 'Quiz.pdf', size: pdf.byteLength, data: pdf } },
    } })
    assert.deepEqual((await scan()).errors, [])
    assert.ok(await prisma.lesson.findUnique({ where: { id: introQuiz.id } }), 'A skipped intro quiz with a PDF must survive rescans')
    await prisma.lessonAttachment.deleteMany({ where: { lessonId: introQuiz.id } })
    await prisma.lessonNote.create({ data: { lessonId: introQuiz.id, content: 'Saved intro quiz note' } })
    assert.deepEqual((await scan()).errors, [])
    assert.ok(await prisma.lesson.findUnique({ where: { id: introQuiz.id } }), 'A skipped intro quiz with a note must survive rescans')
    await prisma.lessonNote.delete({ where: { lessonId: introQuiz.id } })
    assert.deepEqual((await scan()).errors, [])
    assert.equal(await prisma.lesson.findUnique({ where: { id: introQuiz.id } }), null, 'An unused intro quiz can still be retired')

    const oldest = await prisma.lesson.create({ data: {
      moduleId: lesson.moduleId, title: 'Old import', slug: 'old-import', filePath: 'old-import.mp4', fileName: 'old-import.mp4', mimeType: 'video/mp4', createdAt: new Date(0),
    } })
    const duplicate = await prisma.lesson.create({ data: {
      moduleId: lesson.moduleId, title: 'New import', slug: 'new-import', filePath: oldest.filePath, fileName: oldest.fileName, mimeType: oldest.mimeType,
      note: { create: { content: 'Only the duplicate had a note' } },
      attachments: { create: { title: 'Duplicate.pdf', size: pdf.byteLength, data: pdf } },
    } })
    const reconciled = await saveImportedLesson(course.id, {
      moduleId: lesson.moduleId, title: 'Reconciled', slug: duplicate.slug, filePath: duplicate.filePath, fileName: duplicate.fileName, mimeType: duplicate.mimeType,
    })
    assert.equal(reconciled.lesson.id, oldest.id)
    assert.equal(await prisma.lesson.findUnique({ where: { id: duplicate.id } }), null)
    assert.equal((await prisma.lessonNote.findUniqueOrThrow({ where: { lessonId: oldest.id } })).content, 'Only the duplicate had a note', 'A duplicate note must transfer when the retained lesson has no note')
    assert.equal(await prisma.lessonAttachment.count({ where: { lessonId: oldest.id } }), 1)

    assert.equal((await saveNote(request(notesUrl, {}), context)).status, 400)
    assert.equal((await saveNote(request(notesUrl, { content: 1 }), context)).status, 400)
    assert.equal((await saveNote(request(notesUrl, { content: 'x'.repeat(50_001) }), context)).status, 400)
    assert.equal((await saveNote(new NextRequest(`http://localhost${notesUrl}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{' }), context)).status, 400)
    assert.equal((await uploadAttachment(upload(attachmentsUrl, Buffer.from('not PDF')), context)).status, 415)
    assert.equal((await uploadAttachment(upload(attachmentsUrl, pdf, 'Notes.txt', 'text/plain'), context)).status, 415)
    assert.equal((await uploadAttachment(upload(attachmentsUrl, pdf, 'Notes.pdf', 'application/octet-stream'), context)).status, 201)
    assert.equal((await uploadAttachment(upload(attachmentsUrl, Buffer.alloc(0)), context)).status, 400)
    const oversized = new NextRequest(`http://localhost${attachmentsUrl}`, {
      method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=test', 'Content-Length': String(MAX_LESSON_PDF_BYTES + 100_000) }, body: 'x',
    })
    assert.equal((await uploadAttachment(oversized, context)).status, 413)
    const oversizedActualBody = new NextRequest(`http://localhost${attachmentsUrl}`, {
      method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=test', 'Content-Length': '1' }, body: new Uint8Array(MAX_LESSON_PDF_BYTES + 64 * 1024 + 1),
    })
    assert.equal((await uploadAttachment(oversizedActualBody, context)).status, 413, 'Actual bytes must be bounded even if Content-Length is incorrect')
    assert.equal((await uploadAttachment(upload(attachmentsUrl, Buffer.alloc(MAX_LESSON_PDF_BYTES + 1)), context)).status, 413, 'The file limit applies independently of multipart overhead')
    assert.doesNotThrow(() => pdfContentDisposition(`${'😀'.repeat(240)}.pdf`, true))
    assert.match(pdfContentDisposition('Résumé "notes".pdf', true), /filename\*=[^;]*%22notes%22\.pdf$/)

    const wrongLessonContext = { params: Promise.resolve({ lessonId: reading.id, attachmentId: attachment.id }) }
    assert.equal((await getAttachment(request(attachmentUrl), wrongLessonContext)).status, 404)
    assert.equal((await deleteAttachment(request(attachmentUrl), wrongLessonContext)).status, 404)
    const missingContext = { params: Promise.resolve({ lessonId: 'missing' }) }
    assert.equal((await getNote(request(notesUrl), missingContext)).status, 404)
    assert.equal((await saveNote(request(notesUrl, { content: 'note' }), missingContext)).status, 404)
    assert.equal((await listAttachments(request(attachmentsUrl), missingContext)).status, 404)
    assert.equal((await uploadAttachment(upload(attachmentsUrl), missingContext)).status, 404)

    await prisma.course.update({ where: { id: courseId }, data: { hidden: true } })
    assert.equal((await getNote(request(notesUrl), context)).status, 404)
    assert.equal((await saveNote(request(notesUrl, { content: 'hidden' }), context)).status, 404)
    assert.equal((await listAttachments(request(attachmentsUrl), context)).status, 404)
    assert.equal((await uploadAttachment(upload(attachmentsUrl), context)).status, 404)
    assert.equal((await getAttachment(request(attachmentUrl), attachmentContext)).status, 404)
    assert.equal((await deleteAttachment(request(attachmentUrl), attachmentContext)).status, 404)
    await prisma.course.update({ where: { id: courseId }, data: { hidden: false } })

    assert.equal((await saveNote(request(notesUrl, { content: '' }), context)).status, 200)
    assert.equal((await (await getNote(request(notesUrl), context)).json()).content, '', 'Clearing and saving must remove previous note text')
    assert.equal((await deleteAttachment(request(attachmentUrl), attachmentContext)).status, 200)
    assert.equal((await getAttachment(request(attachmentUrl), attachmentContext)).status, 404)
    assert.equal((await deleteAttachment(request(attachmentUrl), attachmentContext)).status, 404)
    assert.ok(await prisma.lessonAttachment.count() > 0)
    await prisma.course.delete({ where: { id: courseId } })
    assert.equal(await prisma.lessonNote.count(), 0)
    assert.equal(await prisma.lessonAttachment.count(), 0, 'Deleting a course must remove saved notes and uploaded PDF bytes')
    console.log('Lesson materials verification passed: notes, editing/clearing, PDFs, previews/downloads, reconnects, read-only folders, rescans, validation, request limits, lesson isolation, hidden courses and cascade cleanup.')
  } finally {
    if (courseId) await prisma.course.deleteMany({ where: { id: courseId } })
    if (originalRoot === undefined) delete process.env.COURSES_ROOT
    else process.env.COURSES_ROOT = originalRoot
    await chmod(directory, 0o755).catch(() => {})
    await rm(root, { recursive: true, force: true })
    await prisma.$disconnect()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
