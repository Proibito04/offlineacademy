import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { courseImportWorkspace, enqueueExerciseImport, retryExerciseImport } from '@/lib/exercise-imports'
import { processNextExerciseImport } from '@/lib/exercise-import-jobs'
import { inspectWorksheet } from '@/lib/exercise-pdf'
import { editCourseLesson } from '@/lib/course-lessons'
import { parseExerciseDefinition } from '@/lib/exercise-types'
import { DELETE as cancelRoute, POST as startRoute } from '@/app/api/courses/[slug]/exercise-imports/route'
import { GET as readPage } from '@/app/api/exercise-imports/[id]/page/[page]/route'
import { GET as readSource } from '@/app/api/exercise-imports/[id]/source/route'

// A small, valid multi-page fixture with separate PDF objects and a real xref.
function fixture(pages: number) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' + pages + ' /Kids [' + Array.from({length: pages}, (_,i) => (3+i) + ' 0 R').join(' ') + '] >>',
    ...Array.from({length:pages}, () => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << >> >>'),
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  for (const [index,object] of Array.from(objects.entries())) {
    offsets.push(pdf.length)
    pdf += (index+1) + ' 0 obj\n' + object + '\nendobj\n'
  }
  const pos = pdf.length
  pdf += 'xref\n0 ' + offsets.length + '\n0000000000 65535 f \n' +
    offsets.slice(1).map(offset => String(offset).padStart(10,'0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + pos + '\n%%EOF'
  return Buffer.from(pdf)
}

async function verifyCancellation() {
  const slug = 'cancellation'
  const course = await prisma.course.create({data:{name:'Cancel imports',slug,path:'/cancel-imports'}})
  const other = await prisma.course.create({data:{name:'Other course',slug:'other-cancellation',path:'/other-cancel-imports'}})
  const module = await prisma.module.create({data:{name:'Lessons',slug:'lessons',courseId:course.id}})
  const ctx = {params:Promise.resolve({slug})}
  const url = (id: string) => 'http://localhost/api/courses/' + slug + '/exercise-imports?requestId=' + id
  const cancel = (id: string, origin = 'http://localhost', courseSlug = slug) =>
    cancelRoute(new NextRequest(url(id),{method:'DELETE',headers:{origin}}),{params:Promise.resolve({slug:courseSlug})})
  const create = (status: string) => prisma.exerciseImport.create({data:{
    id: randomUUID(), courseId:course.id, moduleId:module.id, title:'Test', sourceName:'Test.pdf', sourceData:fixture(1),
    feedbackLanguage:'Italiano', pageCount:1, status,
  }})
  async function checkCancelled(id: string) {
    const row = await prisma.exerciseImport.findUniqueOrThrow({where:{id}})
    assert.equal(row.status,'cancelled')
    assert.equal(row.sourceData.length,0)
    assert.equal(row.batchesJson,'[]')
    assert.equal(row.leaseToken,null)
    assert.equal(row.leaseExpiresAt,null)
    assert.equal(await prisma.lesson.count({where:{exerciseImportId:id}}),0)
    assert.equal((await readSource(new Request(url(id)),{params:Promise.resolve({id})})).status,404)
  }
  const before = randomUUID()
  assert.equal((await cancel(before,'https://cross-origin.example')).status,403)
  assert.equal(await prisma.exerciseImport.count({where:{id:before}}),0)
  assert.equal((await cancel(before)).status,200)
  assert.equal((await cancel(before)).status,200)
  assert.equal((await cancel(before,'http://localhost',other.slug)).status,404)
  const delayed = await startRoute(new NextRequest(url(before),{method:'POST'}),ctx)
  assert.equal((await delayed.json()).job.status,'cancelled')
  await checkCancelled(before)

  // A stalled multipart upload must stop reading even when no further bytes arrive.
  const uploading = randomUUID()
  let started!: () => void, stopped = false
  const reading = new Promise<void>(resolve => { started = resolve })
  const stream = new ReadableStream<Uint8Array>({
    pull() { started() },
    cancel() { stopped = true },
  },{highWaterMark:0})
  const init = {method:'POST',headers:{'content-type':'multipart/form-data; boundary=example'},body:stream,duplex:'half'}
  const bodyRequest = new NextRequest(url(uploading),init)
  const upload = startRoute(bodyRequest,ctx)
  await Promise.race([reading,timeout('Upload did not start.')])
  assert.equal((await cancel(uploading)).status,200)
  assert.equal((await (await Promise.race([upload,timeout('Upload stayed open after cancellation.')])).json()).job.status,'cancelled')
  assert.ok(stopped)
  await checkCancelled(uploading)

  for (const status of ['queued','failed']) {
    const job = await create(status)
    await prisma.exerciseImport.update({where:{id:job.id},data:{batchesJson:'[{"previousBatch":true}]',lastError:'test error'}})
    assert.equal((await cancel(job.id)).status,200)
    await assert.rejects(retryExerciseImport(job.id), /cancelled/)
    await checkCancelled(job.id)
  }

  const generating = await create('queued')
  let began!: () => void, sawAbort = false
  const waiting = new Promise<void>(resolve => { began = resolve })
  const worker = processNextExerciseImport({generate: async (_instructions,_input,signal) => {
    assert.ok(signal)
    began()
    await Promise.race([new Promise<void>(resolve => {
      signal.addEventListener('abort', () => { sawAbort = true; resolve() }, {once:true})
    }),timeout('Active inference did not receive cancellation.')])
    // Even a provider response racing cancellation cannot publish a lesson.
    return JSON.stringify({sections:[],trailing:{page:0,title:'Test'}})
  }})
  await Promise.race([waiting,timeout('Worker did not begin generating.')])
  assert.equal((await cancel(generating.id)).status,200)
  assert.equal(await worker,true)
  assert.ok(sawAbort)
  await checkCancelled(generating.id)
  assert.equal(await processNextExerciseImport(),false)
  console.log('Cancellation passed before and during upload, in queue, during inference, and after failure.')
}

function timeout(message: string): Promise<never> {
  return new Promise((_,reject) => { setTimeout(() => reject(new Error(message)), 6000).unref() })
}

async function verifyLinkedImport() {
  const course = await prisma.course.create({ data: { name: 'Linked worksheet', slug: 'linked-worksheet', path: '/linked-worksheet' } })
  const original = await prisma.module.create({ data: { courseId: course.id, name: 'Original', slug: 'original' } })
  const destination = await prisma.module.create({ data: { courseId: course.id, name: 'Destination', slug: 'destination' } })
  const lesson = await prisma.lesson.create({ data: {
    moduleId: original.id, title: 'Lecture', slug: 'lecture', fileName: 'video.mp4', filePath: 'video.mp4', mimeType: 'video/mp4',
  } })
  const pdf = fixture(1)
  const attachment = await prisma.lessonAttachment.create({ data: { lessonId: lesson.id, title: 'Worksheet.pdf', size: pdf.length, data: pdf } })
  const query = new URLSearchParams({ requestId: randomUUID(), source: 'attachment:' + attachment.id, parentLessonId: lesson.id })
  const request = new NextRequest(`http://localhost/api/courses/${course.slug}/exercise-imports?${query}`, { method: 'POST' })
  const job = await enqueueExerciseImport(course.slug, request)
  await editCourseLesson(course.slug, lesson.id, { moduleId: destination.id })
  const heading = { page: 1, title: 'Practice' }
  const question = { page: 1, label: '1', prompt: 'Choose A', figure: false, parts: [
    { type: 'choice', multiple: false, prompt: 'Select one', options: ['A', 'B'], correct: ['A'], explanation: 'A', keySource: 'worksheet' },
  ] }
  assert.equal(await processNextExerciseImport({
    generate: async () => JSON.stringify({ sections: [{ heading, questions: [question] }], trailing: heading }),
  }), true)
  const completed = await prisma.exerciseImport.findUniqueOrThrow({ where: { id: job.id } })
  assert.equal(completed.status, 'ready', completed.lastError || undefined)
  const exercise = await prisma.lesson.findFirstOrThrow({ where: { exerciseImportId: job.id } })
  assert.equal(exercise.parentLessonId, lesson.id)
  assert.equal(exercise.moduleId, destination.id)
}

async function verifyQuestionCount(dir: string) {
  const slug = 'question-count'
  const course = await prisma.course.create({data:{name:'Question count',slug,path:join(dir,slug)}})
  const module = await prisma.module.create({data:{name:'Lessons',slug:'lessons',courseId:course.id}})
  const enqueue = (questionCount: string) => {
    const query = new URLSearchParams({requestId:randomUUID(),moduleId:module.id,feedbackLanguage:'English',questionCount})
    const form = new FormData()
    form.append('file',new Blob([new Uint8Array(fixture(10))],{type:'application/pdf'}),'Firewall.pdf')
    return enqueueExerciseImport(slug,new NextRequest('http://localhost/api/courses/'+slug+'/exercise-imports?'+query,{method:'POST',body:form}))
  }
  await assert.rejects(enqueue('7'))
  const run = async (id: string, shortBy = -2) => {
    const quotas: number[] = []
    // Return more questions than requested: the worker keeps only each batch's quota.
    const generate = async (instructions: string, input: {text:string}) => {
      const quota = Number(input.text.match(/Question target for this page range: exactly (\d+)/)?.[1])
      assert.ok(instructions.includes('EXACTLY ' + quota + ' question'))
      quotas.push(quota)
      const start = Number(input.text.match(/physical pages (\d+) through/)![1])
      const heading = {title:'Firewalls '+start,page:start}
      const questions = Array.from({length:Math.max(1,quota-shortBy)},(_,i) => ({page:start,label:'Q'+i,prompt:'Concept',figure:false,parts:[
        {type:'written',prompt:'Explain',rubric:'Key idea',example:'Filtering',explanation:'Because.',keySource:'inferred'},
      ]}))
      return JSON.stringify({sections:[{heading,questions}],trailing:heading})
    }
    while (await processNextExerciseImport({generate})) { /* drain */ }
    const lessons = await prisma.lesson.findMany({where:{exerciseImportId:id},include:{exerciseVersions:true}})
    const final = await prisma.exerciseImport.findUniqueOrThrow({where:{id}})
    assert.equal(final.status,'ready',final.lastError ?? '')
    return { quotas, total: lessons.reduce((sum,lesson) => sum + parseExerciseDefinition(JSON.parse(lesson.exerciseVersions[0].definitionJson)).questions.length,0) }
  }
  const ten = await enqueue('10')
  assert.equal(ten.questionCount,10)
  assert.deepEqual(await run(ten.id),{quotas:[4,4,2],total:10})
  // Ranges whose share rounds to zero are skipped without a model call.
  const one = await enqueue('10')
  await prisma.exerciseImport.update({where:{id:one.id},data:{questionCount:1}})
  assert.deepEqual(await run(one.id),{quotas:[1],total:1})
  // A batch that returns too few questions passes its shortfall to the next batch.
  const short = await enqueue('20')
  assert.deepEqual(await run(short.id,2),{quotas:[8,10,6],total:18})
  console.log('Fixed question counts are split across batches and trimmed.')
}

async function verify() {
  assert.match(process.env.DATABASE_URL || '',/^file:\/tmp\//, 'Use a disposable SQLite database under /tmp.')
  assert.equal(await prisma.course.count(),0,'Use an empty database.')
  const dir = await mkdtemp(join(tmpdir(),'academy-import-check-'))
  process.env.COURSES_ROOT = dir
  const files = process.argv.slice(2)
  const sources = files.length ? await Promise.all(files.map(async path => ({ name: basename(path), data: await readFile(path) }))) : [{name:'Worksheet.pdf',data:fixture(6)}]
  try {
    await verifyCancellation()
    await verifyLinkedImport()
    await verifyQuestionCount(dir)
    for (const [n,source] of Array.from(sources.entries())) {
      const slug = 'test-' + n
      const course = await prisma.course.create({data:{name:'Import tests',slug,path:join(dir,slug)}})
      const module = await prisma.module.create({data:{name:'Course module',slug:'course-module',courseId:course.id}})
      const next = await prisma.lesson.create({data:{title:'Next lesson',slug:'next',moduleId:module.id,fileName:'video.mp4',filePath:slug+'-video.mp4',mimeType:'video/mp4'}})
      await prisma.progress.create({data:{courseId:course.id, completed:true}})
      await writeFile(join(dir,source.name),source.data)
      const resource = await prisma.lessonResource.create({data:{lessonId:next.id,title:source.name,filePath:source.name,mimeType:'application/pdf'}})
      const attachment = await prisma.lessonAttachment.create({data:{lessonId:next.id,title:'Personal worksheet.pdf',size:source.data.length,data:source.data}})
      const workspace = await courseImportWorkspace(slug)
      assert.ok(workspace.sources.some(item => item.id === 'resource:' + resource.id))
      assert.ok(workspace.sources.some(item => item.id === 'attachment:' + attachment.id))
      const id = randomUUID()
      const query = new URLSearchParams({requestId:id,moduleId:module.id,beforeLessonId:next.id,feedbackLanguage:'Italiano'})
      if (n % 2 === 0) query.set('source','resource:'+resource.id)
      const url = 'http://localhost/api/courses/'+slug+'/exercise-imports?' + query
      const request = () => {
        if (n % 2 === 0) return new NextRequest(url,{method:'POST'})
        const form = new FormData()
        form.append('file',new Blob([new Uint8Array(source.data)],{type:'application/pdf'}),source.name)
        return new NextRequest(url,{method:'POST',body:form})
      }
      const ctx = {params:Promise.resolve({slug})}
      assert.equal((await startRoute(new NextRequest(url,{method:'POST',headers:{origin:'https://another.example'}}),ctx)).status,403)
      const job = await enqueueExerciseImport(slug,request())
      assert.equal((await enqueueExerciseImport(slug,request())).id,job.id)
      const expected = await inspectWorksheet(source.data)
      assert.equal(job.pageCount,expected)
      assert.ok(expected >= 2)
      const checkSource = await readSource(new Request(url),{params:Promise.resolve({id})})
      assert.deepEqual(Buffer.from(await checkSource.arrayBuffer()),source.data)
      const previewPage = Math.min(expected,7)
      const image = await readPage(new Request(url),{params:Promise.resolve({id,page:String(previewPage)})})
      assert.equal(image.headers.get('Content-Type'),'image/png')
      assert.equal(Buffer.from(await image.arrayBuffer()).readUInt32BE(),0x89504e47)
      assert.equal((await readPage(new Request(url),{params:Promise.resolve({id,page:String(expected+1)})})).status,404)

      let failOnce = expected > 4
      let validatedPages = 0
      let recoveredBatch = false
      // Exercise the worker with a stored override and, for additional fixtures,
      // with the account default. Neither path sends the test PDF to OpenAI.
      const worksheetModel = n === 0 ? 'fixture-worksheet-model' : undefined
      if (worksheetModel) await prisma.exerciseImport.update({ where: { id }, data: { model: worksheetModel } })
      const generate = async (_instructions:string, input: {text:string;model?:string;pdf?:{name:string;data:Buffer}}) => {
        assert.equal(input.model, worksheetModel, 'Every batch and retry must use the worksheet selection.')
        const match = input.text.match(/Extract question starts and section changes from physical pages (\d+) through (\d+)/)
        assert.ok(match && input.pdf)
        const start = Number(match[1]),end = Number(match[2])
        assert.equal(await inspectWorksheet(input.pdf.data),Math.min(expected,end+2)-Math.max(1,start-1)+1)
        if (start>1 && failOnce) { failOnce = false; return '{"sections":"malformed"}' }
        validatedPages += end-start+1
        const heading = start > 4 ? {title:'Part 2',page:5} : {title:'Part 1',page:1}
        // The inference boundary is mocked. Real PDF bytes, crop, parse, commit,
        // retries, saved figure pages, grading metadata and navigation are tested.
        const question = {page:start,prompt:'Shared diagram',label:'Question '+start,figure:true,parts:[
          {type:'choice',prompt:'Select statements',options:['A','B','C'],multiple:true,correct:['A','C'],explanation:'Due opzioni.',keySource:'inferred'},
          {type:'written',prompt:'Justify',rubric:'Equivalent formula',example:'H(K, M)',explanation:'Giustificazione.',keySource:'inferred'},
          {type:'blank',prompt:'Complète le mot',accepted:['école'],explanation:'Accent aigu.',keySource:'worksheet'},
          {type:'written',prompt:'Écoute le document',rubric:'',example:'',explanation:'',missingMaterial:'Audio recording',keySource:'inferred'},
        ]}
        return JSON.stringify({sections:[{heading,questions:[question]}],trailing:heading})
      }
      while (await processNextExerciseImport({generate})) {
        const current = await prisma.exerciseImport.findUniqueOrThrow({where:{id},select:{status:true,nextPage:true}})
        if (current.status === 'failed') {
          assert.equal(recoveredBatch, false, 'A resumed import must make progress.')
          recoveredBatch = true
          assert.equal(current.nextPage,5)
          assert.equal(await prisma.lesson.count({where:{exerciseImportId:id}}),0)
          await retryExerciseImport(id)
          // Simulate process death after a claim.
          await prisma.exerciseImport.update({where:{id},data:{status:'processing',leaseToken:'dead',leaseExpiresAt:new Date(0)}})
        }
      }
      assert.equal(validatedPages,expected)
      const [old,lessons] = await Promise.all([
        prisma.exerciseImport.findUniqueOrThrow({where:{id}}),
        prisma.lesson.findMany({where:{moduleId:module.id},orderBy:{order:'asc'},include:{exerciseVersions:true}}),
      ])
      assert.equal(old.status,'ready')
      assert.equal(lessons.at(-1)?.id,next.id)
      assert.equal(lessons.length,expected>4?3:2)
      assert.equal(await prisma.progress.count({where:{courseId:course.id,completed:true}}),0)
      for (const lesson of lessons.slice(0,-1)) {
        const definition = parseExerciseDefinition(JSON.parse(lesson.exerciseVersions[0].definitionJson))
        assert.equal(definition.feedbackLanguage,'Italiano')
        const parts = definition.questions[0].parts
        assert.deepEqual(parts.map(part=>part.type),['choice','written','blank','written'])
        assert.ok(parts[2].type === 'blank' && parts[2].accepted.includes('école'))
        assert.equal(parts[3].missingMaterial,'Audio recording')
        assert.equal(definition.questions[0].figure,true)
      }
      const versionId = lessons[0].exerciseVersions[0].id
      const attempt = await prisma.exerciseAttempt.create({data:{versionId,total:4}})
      const refused = await cancelRoute(new NextRequest(url,{method:'DELETE'}),ctx)
      assert.equal(refused.status,409)
      assert.deepEqual((await prisma.exerciseImport.findUniqueOrThrow({where:{id}})).sourceData,source.data)
      assert.equal(await prisma.exerciseAttempt.count({where:{id:attempt.id}}),1)
      console.log(source.name, expected+' pages checked.' + (recoveredBatch ? ' Import resumed after failure and restart.' : ''))
    }
  } finally { await rm(dir,{recursive:true,force:true}) }
}
verify().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>prisma.$disconnect())
