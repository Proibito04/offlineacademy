import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prisma } from '@/lib/prisma'
import { getCoursesRootPath, scanCoursesDirectory } from '@/lib/scanner'
import { GET, POST } from '@/app/api/settings/route'

// Run against a fresh, disposable database after prisma db push.
async function main() {
  assert.equal(await prisma.course.count(), 0, 'Use an empty test database')
  assert.equal(await prisma.setting.count(), 0, 'Use an empty test database')
  const originalRoot = process.env.COURSES_ROOT
  const root = await mkdtemp(join(tmpdir(), 'course-settings-'))
  try {
    delete process.env.COURSES_ROOT
    assert.equal(await getCoursesRootPath(), './My_Courses')
    await prisma.setting.create({ data: { key: 'coursesRoot', value: '/saved/courses' } })
    assert.equal(await getCoursesRootPath(), '/saved/courses')
    process.env.COURSES_ROOT = '   '
    assert.equal(await getCoursesRootPath(), '/saved/courses')

    process.env.COURSES_ROOT = root
    const modulePath = join(root, 'Environment course', '01 - Introduction')
    await mkdir(modulePath, { recursive: true })
    await writeFile(join(modulePath, '01 - Welcome.mp4'), '')
    const settings = await (await GET()).json()
    assert.equal(settings.coursesRoot, root)
    assert.equal(settings.coursesRootSource, 'environment')
    assert.equal(await getCoursesRootPath(), root)
    const scan = await scanCoursesDirectory({ autoFetchQuizzes: false })
    assert.deepEqual(scan.errors, [])
    assert.equal(scan.coursesCreated, 1)
    assert.equal(scan.lessonsCreated, 1)
    assert.equal((await prisma.course.findFirstOrThrow()).path, join(root, 'Environment course'))

    for (const body of [{ coursesRoot: '/wrong' }, { key: 'coursesRoot', value: '/wrong' }]) {
      const response = await POST(new Request('http://localhost/api/settings', {
        method: 'POST', body: JSON.stringify(body),
      }))
      assert.equal(response.status, 400)
    }
    const quizResponse = await POST(new Request('http://localhost/api/settings', {
      method: 'POST', body: JSON.stringify({ autoFetchQuizzes: 'false' }),
    }))
    assert.equal(quizResponse.status, 200)

    delete process.env.COURSES_ROOT
    const savedResponse = await POST(new Request('http://localhost/api/settings', {
      method: 'POST', body: JSON.stringify({ coursesRoot: root }),
    }))
    assert.equal(savedResponse.status, 200)
    assert.equal(await getCoursesRootPath(), root)
    assert.equal((await (await GET()).json()).coursesRootSource, 'settings')
    console.log('Course directory settings verification passed')
  } finally {
    if (originalRoot === undefined) delete process.env.COURSES_ROOT
    else process.env.COURSES_ROOT = originalRoot
    await rm(root, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
}).finally(() => prisma.$disconnect())
