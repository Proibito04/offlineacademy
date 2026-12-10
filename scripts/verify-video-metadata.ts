import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, relative } from 'node:path'
import { NextRequest } from 'next/server'
import { POST as scanRoute } from '@/app/api/scan/route'
import { prisma } from '@/lib/prisma'
import { runMediaProcess } from '@/lib/media-process'
import { scanCoursesDirectory } from '@/lib/scanner'
import { scanVideoMetadata } from '@/lib/video-metadata'

// DATABASE_URL=file:/tmp/.../test.db bun --bun prisma db push, then run:
// bun --conditions=react-server scripts/verify-video-metadata.ts
async function main() {
  assert.match(process.env.DATABASE_URL || '', /^file:\/tmp\//, 'Use a disposable database under /tmp.')
  assert.equal(await prisma.course.count(), 0, 'Use an empty disposable database.')
  const directory = await mkdtemp(join(tmpdir(), 'offlineacademy-video-metadata-'))
  const originalEnvironment = {
    COURSES_ROOT: process.env.COURSES_ROOT,
    LESSON_UPLOAD_DIR: process.env.LESSON_UPLOAD_DIR,
    TRANSCRIPTION_ENABLED: process.env.TRANSCRIPTION_ENABLED,
    FFPROBE_PATH: process.env.FFPROBE_PATH,
  }
  const root = join(directory, 'courses')
  const unit = join(root, 'Metadata Course', '01 - Unit')
  const uploads = join(directory, 'uploads')
  process.env.COURSES_ROOT = root
  process.env.LESSON_UPLOAD_DIR = uploads
  process.env.TRANSCRIPTION_ENABLED = 'false'
  delete process.env.FFPROBE_PATH

  try {
    await mkdir(unit, { recursive: true })
    await mkdir(uploads, { recursive: true })
    const fixture = join(unit, '01 - Léçon "quoted" $1 & spaces.mp4')
    await runMediaProcess('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=32x32:r=10',
      '-t', '3', '-an', '-c:v', 'mpeg4', '-threads', '1', '-y', fixture])

    const first = await scanCoursesDirectory()
    assert.deepEqual(first.errors, [])
    assert.equal(first.videosScanned, 1, 'Default quick scan must inspect a newly discovered video.')
    assert.equal(first.videosUpdated, 1)
    const lesson = await prisma.lesson.findFirstOrThrow({ where: { type: 'VIDEO' }, include: { module: true } })
    assert.equal(lesson.duration, 3, 'Real FFprobe duration must reach the stored lesson.')
    assert.equal(lesson.fileName, basename(fixture), 'Shell-sensitive and Unicode paths remain intact.')
    const history = await prisma.progress.create({ data: {
      lessonId: lesson.id, courseId: lesson.module.courseId, moduleId: lesson.moduleId,
      position: 2, completed: true,
    } })
    const bookmark = await prisma.bookmark.create({ data: {
      lessonId: lesson.id, courseId: lesson.module.courseId, moduleId: lesson.moduleId,
      position: 1, note: 'Keep this bookmark',
    } })
    const note = await prisma.lessonNote.create({ data: { lessonId: lesson.id, content: 'Keep these notes' } })

    await prisma.lesson.update({ where: { id: lesson.id }, data: { duration: 99 } })
    const quick = await scanCoursesDirectory()
    assert.deepEqual(quick.errors, [])
    assert.equal(quick.videosScanned, 0, 'Quick scan must reuse known durations.')
    assert.equal((await prisma.lesson.findUniqueOrThrow({ where: { id: lesson.id } })).duration, 99)

    const futureFile = join(unit, '02 - Future import.mp4')
    await cp(fixture, futureFile)
    const future = await scanCoursesDirectory()
    assert.deepEqual(future.errors, [])
    assert.equal(future.videosUpdated, 1, 'Every future imported video receives duration on quick scan.')
    assert.equal((await prisma.lesson.findFirstOrThrow({ where: { filePath: relative(root, futureFile) } })).duration, 3)

    const hiddenFolder = join(root, 'Hidden Course', '01 - Unit')
    await mkdir(hiddenFolder, { recursive: true })
    const hiddenFile = join(hiddenFolder, 'hidden.mp4')
    await cp(fixture, hiddenFile)
    const hiddenCourse = await prisma.course.create({ data: {
      name: 'Hidden Course', slug: 'hidden-course', path: join(root, 'Hidden Course'), hidden: true,
    } })
    const hiddenModule = await prisma.module.create({ data: { courseId: hiddenCourse.id, name: 'Unit', slug: 'unit' } })
    const hidden = await prisma.lesson.create({ data: {
      moduleId: hiddenModule.id, title: 'Hidden video', slug: 'hidden', mimeType: 'video/mp4',
      fileName: basename(hiddenFile), filePath: relative(root, hiddenFile),
    } })
    const uploadName = `${randomUUID()}.mp4`
    await cp(fixture, join(uploads, uploadName))
    const uploaded = await prisma.lesson.create({ data: {
      moduleId: lesson.moduleId, title: 'Uploaded video', slug: 'uploaded', mimeType: 'video/mp4',
      fileName: 'uploaded.mp4', filePath: `.offlineacademy-uploads/${uploadName}`,
    } })

    const fullResponse = await scanRoute(new NextRequest('http://localhost/api/scan', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fullScan: true }),
    }))
    assert.equal(fullResponse.status, 200)
    const full = await fullResponse.json()
    assert.equal(full.success, true)
    assert.deepEqual(full.errors, [])
    assert.equal(full.videosScanned, 4, 'Full scan must inspect imported, hidden, and uploaded saved videos.')
    assert.equal(full.videosUpdated, 3, 'Full scan must repair stale duration and fill hidden/uploaded durations.')
    for (const id of [lesson.id, hidden.id, uploaded.id]) {
      assert.equal((await prisma.lesson.findUniqueOrThrow({ where: { id } })).duration, 3)
    }
    const rescannedHistory = await prisma.progress.findUniqueOrThrow({ where: { id: history.id } })
    assert.deepEqual({ ...rescannedHistory, updatedAt: undefined }, { ...history, updatedAt: undefined },
      'Discovery preserves progress identity, positions, completion, and watch timestamps.')
    const rescannedBookmark = await prisma.bookmark.findUniqueOrThrow({ where: { id: bookmark.id } })
    assert.deepEqual({ ...rescannedBookmark, updatedAt: undefined }, { ...bookmark, updatedAt: undefined })
    assert.deepEqual(await prisma.lessonNote.findUniqueOrThrow({ where: { lessonId: lesson.id } }), note)

    // A bad or missing source must not erase valid metadata or stop later files.
    await writeFile(fixture, 'not a readable video')
    await rm(hiddenFile)
    await prisma.lesson.update({ where: { id: uploaded.id }, data: { duration: null } })
    const failure = await scanVideoMetadata({ refresh: true })
    assert.equal(failure.videosScanned, 4)
    assert.equal(failure.errors.length, 2)
    assert.equal(failure.videosUpdated, 1, 'Unreadable media must not stop other videos from being processed.')
    for (const id of [lesson.id, hidden.id, uploaded.id]) {
      assert.equal((await prisma.lesson.findUniqueOrThrow({ where: { id } })).duration, 3, 'A failed probe preserves a known duration.')
    }
    assert.deepEqual(await prisma.progress.findUniqueOrThrow({ where: { id: history.id } }), rescannedHistory, 'Metadata-only scans never write progress rows.')
    assert.deepEqual(await prisma.bookmark.findUniqueOrThrow({ where: { id: bookmark.id } }), rescannedBookmark)

    // Missing FFprobe is reported and preserves existing metadata as well.
    process.env.FFPROBE_PATH = join(directory, 'missing-ffprobe')
    const noProbe = await scanVideoMetadata({ refresh: true })
    assert.ok(noProbe.errors.length > 0)
    assert.equal(noProbe.videosUpdated, 0)
    assert.equal((await prisma.lesson.findUniqueOrThrow({ where: { id: lesson.id } })).duration, 3)

    console.log('Passed: quick and full scans, future imports, cached/stale durations, hidden/uploaded videos, Unicode/shell-sensitive paths, failed probes, and preserved IDs/history/bookmarks/notes.')
  } finally {
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await prisma.$disconnect()
    await rm(directory, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
