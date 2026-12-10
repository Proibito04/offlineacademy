import assert from 'node:assert/strict'
import { mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { scanCoursesDirectory } from '@/lib/scanner'
import { editExercise, exerciseOverview, getAttempt, gradeAttempt, saveAnswers, startAttempt, submitAttempt } from '@/lib/exercise-attempts'
import { exerciseDefinitionSchema, type ExerciseDefinition } from '@/lib/exercise-types'
import { POST as updateProgress } from '@/app/api/progress/route'
import { POST as openAttempt } from '@/app/api/exercises/[lessonId]/attempts/route'

async function main() {
  const folder = await mkdtemp(join(tmpdir(), 'academy-exercise-attempts-'))
  process.env.DATABASE_URL = 'file:' + join(folder, 'test.db')
  process.env.COURSES_ROOT = join(folder, 'courses')
  process.env.TRANSCRIPTION_ENABLED = 'false'
  await mkdir(process.env.COURSES_ROOT)
  const { execFileSync } = await import('node:child_process')
  execFileSync('bun', ['--bun', 'prisma', 'db', 'push', '--skip-generate'], { env: process.env, stdio: 'inherit' })
  const common = { prompt: '', keySource: 'inferred' as const, explanation: 'A saved explanation.' }
  const definition = exerciseDefinitionSchema.parse({ feedbackLanguage: 'English', questions: [
    { id: 'q1', label: '1', page: 1, prompt: 'A multipart worksheet question', parts: [
      { ...common, id: 'choice', type: 'choice', multiple: true, options: ['A','B','C'], correct: ['A','C'] },
      { ...common, id: 'blank', type: 'blank', accepted: ['café'] },
      { ...common, id: 'match', type: 'match', left: ['one','two'], right: ['uno','due'], correct: ['uno','due'] },
      { ...common, id: 'order', type: 'order', items: ['third','first','second'], correct: ['first','second','third'] },
      { ...common, id: 'written', type: 'written', rubric: 'Explain the choice.', example: 'An example explanation.' },
      { ...common, id: 'audio', type: 'blank', missingMaterial: 'Recording required.', accepted: [] },
    ] },
  ] })
  try {
    assert.equal(await prisma.course.count(), 0)
    const course = await prisma.course.create({ data: { name: 'ISS', slug: 'iss', path: join(process.env.COURSES_ROOT,'ISS') } })
    const module = await prisma.module.create({ data: { name: 'Practice', slug: 'practice', courseId: course.id } })
    const source = await prisma.exerciseImport.create({ data: { courseId: course.id, moduleId: module.id, title: 'Examples',
      sourceName: 'example.pdf', sourceData: Buffer.from('%PDF-1.6'), feedbackLanguage: 'English', pageCount: 1, status: 'ready' } })
    const { id } = await prisma.lesson.create({ data: { title: 'Section one', slug: 'section', type: 'EXERCISE',
      filePath: '.offlineacademy-exercises/' + source.id + '/0', fileName: 'worksheet', mimeType: 'application/vnd.offlineacademy.exercise',
      moduleId: module.id, exerciseImportId: source.id, exerciseVersions: { create: { number: 1, definitionJson: JSON.stringify(definition) } } } })
    const url = `http://localhost/api/exercises/${id}/attempts`
    const open = (body?: string | Uint8Array<ArrayBuffer>, headers?: Record<string, string>) =>
      openAttempt(new NextRequest(url, { method: 'POST', body, headers }), { params: { lessonId: id } })
    const jsonHeaders = { 'Content-Type': 'application/json' }
    assert.equal((await open(undefined, { Origin: 'https://other.example' })).status, 403)
    assert.equal((await open('unreadable')).status, 415)
    assert.equal((await open('{', jsonHeaders)).status, 400)
    const [empty, browser] = await Promise.all([open(new Uint8Array(0)), open('{"latest":false}', jsonHeaders)])
    assert.equal(empty.status, 200)
    assert.equal(browser.status, 200)
    const [a, b] = await Promise.all([empty.json(), browser.json()])
    assert.equal(a.id, b.id)
    assert.equal((await (await open()).json()).id, a.id)
    assert.equal(a.total, 5)
    assert.equal(JSON.stringify(a.definition).includes('An example explanation'), false)
    const answers = { choice: ['C','A'], blank: 'cafe\u0301', match: ['uno','due'], order: ['first','second','third'], written: 'I chose A and C.' }
    await assert.rejects(saveAnswers(id, a.id, 0, {choice: ['absent']}), /format/)
    const saved = await saveAnswers(id, a.id, 0, answers)
    await assert.rejects(saveAnswers(id, a.id, 0, {}), /another device/)
    assert.deepEqual((await getAttempt(id,a.id)).answers, answers)
    const pending = await submitAttempt(id,a.id,saved.revision,answers)
    assert.equal(pending.status, 'pending')
    assert.equal(pending.correct,4)
    assert.equal(pending.graded,4)
    assert.ok(pending.error)
    assert.equal((await submitAttempt(id,a.id,saved.revision,{})).status,'pending')
    assert.equal((await gradeAttempt(id,a.id, async () => '{"results":[]}')).status,'pending')
    const result = await gradeAttempt(id,a.id, async () => JSON.stringify({ results:[{ id:'written', correct:false, feedback:'Explain how you reached the conclusion.' }] }))
    assert.equal(result.status,'graded')
    assert.equal(result.correct,4)
    const changed: ExerciseDefinition = structuredClone(definition)
    const choice = changed.questions[0].parts[0]
    assert.equal(choice.type,'choice')
    if (choice.type === 'choice') choice.correct = ['B']
    await editExercise(id, 1, changed)
    await assert.rejects(editExercise(id, 1, changed), /another device/)
    const again = await startAttempt(id)
    assert.notEqual(again.id, a.id)
    assert.equal(again.version, 2)
    assert.deepEqual(again.answers, {})
    const second = await submitAttempt(id,again.id,0,{choice:['A','C']})
    assert.equal(second.correct,0)
    assert.equal(second.status,'graded')
    assert.equal((await getAttempt(id,a.id)).results.choice.expected,'A\nC')
    const overview = await exerciseOverview(id)
    assert.equal(overview.attempts.length,2)
    assert.deepEqual(overview.stats,{best:80,latest:0,average:40})
    const bypass = await updateProgress(new NextRequest('http://localhost/api/progress',{ method:'POST',
      body:JSON.stringify({lessonId:id,courseId:course.id,moduleId:module.id,position:0,completed:false}) }))
    assert.equal(bypass.status,409)
    assert.ok(await prisma.progress.findFirst({where:{lessonId:id,completed:true}}))
    assert.ok(await prisma.progress.findFirst({where:{courseId:course.id,lessonId:null,completed:true}}))
    const scan = await scanCoursesDirectory()
    assert.deepEqual(scan.errors,[])
    assert.equal((await exerciseOverview(id)).attempts.length,2)
    const oldDraft = await startAttempt(id)
    const oldWithAnswers = await saveAnswers(id, oldDraft.id, 0, {blank:'café'})
    await editExercise(id, 2, changed)
    assert.equal((await startAttempt(id)).id, oldDraft.id)
    const latest = await open('{"latest":true}', jsonHeaders)
    assert.equal(latest.status, 200)
    const revised = await latest.json()
    assert.equal(revised.version, 3)
    assert.equal((await startAttempt(id, true)).id, revised.id)
    assert.equal((await getAttempt(id, oldDraft.id)).revision, oldWithAnswers.revision)
    assert.deepEqual((await getAttempt(id, oldDraft.id)).answers,{blank:'café'})
    assert.deepEqual((await exerciseOverview(id)).stats, overview.stats)
    console.log('Verified five answer formats, draft concurrency, grade recovery, immutable retakes, completion and rescan retention.')
  } finally { await prisma.$disconnect() }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
