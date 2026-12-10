'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { WorksheetModelField } from '@/components/WorksheetModelField'
import type { courseImportWorkspace } from '@/lib/exercise-imports'
import { isLessonActivity } from '@/lib/course-lesson-groups'

type Workspace = Awaited<ReturnType<typeof courseImportWorkspace>>
type ImportJob = Workspace['jobs'][number]
const selectClass = 'w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm'
const active = (job: ImportJob) => job.status === 'processing' || job.status === 'queued'

// Some personal Tailscale deployments serve over HTTP. getRandomValues is available there.
function requestId() {
  const values = crypto.getRandomValues(new Uint8Array(16))
  values[6] = (values[6] & 15) | 64
  values[8] = (values[8] & 63) | 128
  const hex = Array.from(values, value => value.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-')
}

class ImportError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

async function readResponse(response: Response) {
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new ImportError(data.error || 'Could not save your worksheet. Please try again.', response.status)
  return data
}

export function WorksheetImport({ data, initialModule, initialParent }: { data: Workspace; initialModule?: string; initialParent?: string }) {
  const router = useRouter()
  const { course, modules, sources } = data
  const parentModule = initialParent && modules.find(module =>
    module.lessons.some(lesson => lesson.id === initialParent && !isLessonActivity(lesson.type))
  )
  const [moduleId,setModule] = useState((parentModule || modules.find(item => item.id === initialModule) || modules[0])?.id || '')
  const [parentLessonId, setParentLessonId] = useState(parentModule ? initialParent || '' : '')
  const [before,setBefore] = useState('')
  const [source,setSource] = useState('')
  const [file,setFile] = useState<File | null>(null)
  const [language,setLanguage] = useState('Worksheet language')
  const [model, setModel] = useState<string | null>(null)
  const [questionCount, setQuestionCount] = useState('')
  const [jobs,setJobs] = useState(data.jobs)
  const [uploadId,setUploadId] = useState<string | null>(null)
  const submitting = uploadId !== null
  const [error,setError] = useState('')
  const [notice,setNotice] = useState('')
  const [pollError,setPollError] = useState('')
  const [retrying,setRetrying] = useState('')
  const launch = useRef<string | null>(null)
  const id = useRef<string | null>(null)
  const transfer = useRef<{ id: string; controller: AbortController } | null>(null)
  const revision = useRef(0)
  const stopping = useRef(new Set<string>())
  const [cancelling,setCancelling] = useState<string[]>([])
  const coursePath = '/course/' + encodeURIComponent(course.slug)
  const endpoint = '/api/courses/' + encodeURIComponent(course.slug) + '/exercise-imports'
  const hasWork = jobs.some(active)
  const transferName = source ? sources.find(item => item.id === source)?.title || 'Worksheet' : file?.name || 'Worksheet upload'
  const uploadStopped = Boolean(uploadId && transfer.current?.controller.signal.aborted)
  const moduleLessons = modules.find(module => module.id === moduleId)?.lessons ?? []
  const parentLessons = moduleLessons.filter(lesson => !isLessonActivity(lesson.type))

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const read = ++revision.current
    const updated = await readResponse(await fetch(endpoint, { cache: 'no-store', signal }))
    if (signal?.aborted || read !== revision.current) return
    setPollError('')
    setJobs(updated.jobs)
    const mine = (updated.jobs as ImportJob[]).find(job => job.id === launch.current)
    if (mine?.status === 'ready' && mine.lessons[0]) {
      launch.current = null
      router.push('/watch/' + mine.lessons[0].id + '?course=' + encodeURIComponent(course.slug))
    }
  }, [course.slug, endpoint, router])

  useEffect(() => {
    if (!hasWork) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        await refresh(controller.signal)
      } catch {
        if (!controller.signal.aborted) setPollError('Could not refresh the import status. Reconnecting…')
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 2500)
      }
    }
    timer = setTimeout(poll, 1000)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [hasWork, refresh])

  function remember(job: ImportJob) {
    ++revision.current
    setJobs(list => list.some(item => item.id === job.id)
      ? list.map(item => item.id === job.id ? job : item)
      : [job, ...list])
  }

  function finishTransfer(key: string) {
    if (transfer.current?.id !== key) return
    transfer.current = null
    setUploadId(null)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (transfer.current) return
    setError('')
    setNotice('')
    if (!source && (!file || file.size > 20 * 1024 * 1024)) { setError('Choose a PDF of 20 MB or less.'); return }
    const key = id.current ||= requestId()
    const controller = new AbortController()
    launch.current = null
    transfer.current = { id: key, controller }
    setUploadId(key)
    try {
      const query = new URLSearchParams({ requestId: key, feedbackLanguage: language.trim() || 'Worksheet language' })
      if (moduleId) query.set('moduleId',moduleId)
      if (parentLessonId) query.set('parentLessonId', parentLessonId)
      else if (before) query.set('beforeLessonId',before)
      if (source) query.set('source',source)
      if (model) query.set('model', model)
      if (questionCount) query.set('questionCount', questionCount)
      const form = new FormData()
      if (!source && file) form.append('file',file)
      const { job } = await readResponse(await fetch(endpoint + '?' + query, { method: 'POST', body: source ? undefined : form, signal: controller.signal }))
      if (controller.signal.aborted) return
      id.current = null
      launch.current = active(job) ? job.id : null
      remember(job)
      if (job.status === 'cancelled') setNotice('Worksheet import cancelled.')
      if (job.status === 'ready' && job.lessons[0]) router.push('/watch/' + job.lessons[0].id + '?course=' + encodeURIComponent(course.slug))
    } catch (failure) { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not start the import.') }
    finally { if (!controller.signal.aborted) finishTransfer(key) }
  }

  async function cancel(key: string, name: string) {
    if (stopping.current.has(key)) return
    stopping.current.add(key)
    setCancelling(Array.from(stopping.current))
    if (transfer.current?.id === key) transfer.current.controller.abort()
    if (launch.current === key) launch.current = null
    ++revision.current
    setError(''); setNotice('')
    const query = new URLSearchParams({ requestId: key, sourceName: name })
    try {
      const { job } = await readResponse(await fetch(endpoint + '?' + query, { method: 'DELETE' }))
      remember(job)
      setNotice(`${name} cancelled.`)
      if (id.current === key) id.current = null
      finishTransfer(key)
    } catch (failure) {
      if (failure instanceof ImportError && failure.status === 409) {
        setNotice(`${name} finished before it could be cancelled. Its lessons have been published.`)
        if (id.current === key) id.current = null
        finishTransfer(key)
        try { await refresh() } catch { setPollError('Could not refresh the import list. Reload to see the finished lessons.') }
      } else {
        const detail = failure instanceof Error ? failure.message : 'The server is unavailable.'
        setError(`Could not confirm cancellation of ${name}. ${detail} Retry cancellation.`)
      }
    } finally {
      stopping.current.delete(key)
      setCancelling(Array.from(stopping.current))
    }
  }

  async function retry(job: ImportJob) {
    setRetrying(job.id)
    setError('')
    setNotice('')
    try {
      await readResponse(await fetch('/api/exercise-imports/' + job.id + '/retry', { method: 'POST' }))
      launch.current = job.id
      ++revision.current
      setJobs(list => list.map(item => item.id === job.id && item.status === 'failed' ? { ...item, status: 'queued', lastError: null } : item))
      await refresh()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not retry the import.')
      if (failure instanceof ImportError && failure.status === 409) {
        try { await refresh() } catch { setPollError('Could not refresh the import list. Reload to see the current status.') }
      }
    }
    finally { setRetrying('') }
  }

  return <main className="container mx-auto max-w-3xl space-y-6 px-4 py-8">
    <div><Link className="text-sm text-muted-foreground hover:underline" href={coursePath}>{course.displayName || course.name}</Link>
      <h1 className="mt-1 text-2xl font-semibold">Create exercise from PDF</h1></div>
    <Card><CardContent className="p-5">
      <form className="space-y-5" onSubmit={submit} onChange={() => { id.current = null }}>
        <div className="space-y-2"><Label htmlFor="worksheet-source">Worksheet</Label>
          {sources.length > 0 && <select id="worksheet-source" className={selectClass} value={source} onChange={event => setSource(event.target.value)} disabled={submitting}>
            <option value="">Upload a PDF from this device</option>
            {sources.map(item => <option key={item.id} value={item.id}>{item.title} — {item.context}</option>)}
          </select>}
          {!source && <Input id={sources.length ? 'worksheet-upload' : 'worksheet-source'} aria-label="Upload worksheet PDF, up to 20 MB" type="file" accept="application/pdf,.pdf" required disabled={submitting} onChange={event => setFile(event.target.files?.[0] || null)} />}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2"><Label htmlFor="worksheet-module">Module</Label>
            <select id="worksheet-module" className={selectClass} value={moduleId} disabled={submitting} onChange={event => { setModule(event.target.value); setParentLessonId(''); setBefore('') }}>
              {!modules.length && <option value="">Lessons</option>}{modules.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></div>
          {parentLessons.length > 0 && <div className="space-y-2"><Label htmlFor="worksheet-parent">Associated lesson</Label>
            <select id="worksheet-parent" className={selectClass} value={parentLessonId} disabled={submitting} onChange={event => setParentLessonId(event.target.value)}>
              <option value="">Standalone exercise</option>{parentLessons.map(lesson => <option key={lesson.id} value={lesson.id}>{lesson.title}</option>)}
            </select></div>}
          {!parentLessonId && <div className="space-y-2"><Label htmlFor="worksheet-before">Position</Label>
            <select id="worksheet-before" className={selectClass} value={before} disabled={submitting} onChange={event => setBefore(event.target.value)}>
              <option value="">At the end</option>{moduleLessons.map(item => <option key={item.id} value={item.id}>Before {item.title}</option>)}
            </select></div>}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <WorksheetModelField value={model} onChange={setModel} disabled={submitting} />
          <div className="space-y-2"><Label htmlFor="worksheet-question-count">Number of questions</Label>
            <select id="worksheet-question-count" className={selectClass} value={questionCount} disabled={submitting} onChange={event => setQuestionCount(event.target.value)}>
              <option value="">Automatic</option>
              {['10', '20', '40'].map(count => <option key={count} value={count}>{count} questions</option>)}
            </select></div>
        </div>
        <div className="space-y-2"><Label htmlFor="worksheet-language">Feedback language</Label>
          <Input id="worksheet-language" list="worksheet-languages" maxLength={64} disabled={submitting} value={language} onChange={event => setLanguage(event.target.value)} />
          <datalist id="worksheet-languages">{['Worksheet language','English','Français','Italiano','Español','Deutsch'].map(item => <option key={item} value={item} />)}</datalist>
        </div>
        <p className="text-sm text-muted-foreground">ChatGPT will read this PDF and create one exercise per section, using its printed exercises and writing questions about lesson content. Automatic lets ChatGPT decide how many; a fixed number is spread across the pages. Manage your connection and default model in <Link className="underline" href="/settings#chatgpt">Settings</Link>.</p>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={submitting}>{submitting ? (uploadStopped ? (source ? 'Import request stopped' : 'Upload stopped') : source ? 'Starting import…' : 'Uploading PDF…') : 'Create exercise lessons'}</Button>
          {uploadId && <Button type="button" variant="outline" disabled={cancelling.includes(uploadId)} onClick={() => void cancel(uploadId, transferName)}>
            {cancelling.includes(uploadId) ? 'Cancelling…' : uploadStopped ? 'Retry cancellation' : source ? 'Cancel import' : 'Cancel upload'}
          </Button>}
        </div>
      </form>
    </CardContent></Card>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {pollError && <p role="status" className="text-sm text-muted-foreground">{pollError}</p>}
    {jobs.length > 0 && <Card><CardHeader><CardTitle className="text-lg">Worksheet imports</CardTitle></CardHeader><CardContent className="divide-y">
      {jobs.map(job => <div key={job.id} className="space-y-2 py-4 first:pt-0 last:pb-0">
        <p id={`worksheet-name-${job.id}`} className="break-words font-medium">{job.sourceName}</p>
        {(job.model || job.questionCount) && <p className="break-words text-xs text-muted-foreground">{[job.model && 'Generation model · ' + job.model, job.questionCount && job.questionCount + ' questions'].filter(Boolean).join(' · ')}</p>}
        {active(job) && <div role="status" className="space-y-2"><p className="text-sm text-muted-foreground">{job.nextPage === 1 && job.status === 'queued' ? 'Queued' : 'Reading worksheet'} · {job.nextPage - 1} of {job.pageCount} pages processed</p>
          <Progress value={100 * (job.nextPage - 1) / job.pageCount} aria-label="Worksheet import progress" /></div>}
        {job.status === 'failed' && <p className="text-sm text-destructive">{job.lastError || 'Import interrupted.'}</p>}
        {job.status === 'cancelled' && <p className="text-sm text-muted-foreground">Cancelled</p>}
        {(active(job) || job.status === 'failed') && job.id !== uploadId && <div className="flex flex-wrap gap-2">
          {job.status === 'failed' && <Button size="sm" variant="outline" type="button" disabled={Boolean(retrying) || cancelling.includes(job.id)} aria-describedby={`worksheet-name-${job.id}`} onClick={() => void retry(job)}>Retry import</Button>}
          <Button size="sm" variant="outline" type="button" disabled={retrying === job.id || cancelling.includes(job.id)} aria-describedby={`worksheet-name-${job.id}`} onClick={() => void cancel(job.id, job.sourceName)}>
            {cancelling.includes(job.id) ? 'Cancelling…' : 'Cancel import'}
          </Button>
        </div>}
        {job.status === 'ready' && (job.lessons.length ? <ul className="space-y-1">
          {job.lessons.map(lesson => <li key={lesson.id}><Link className="text-sm text-primary hover:underline" href={'/watch/' + lesson.id + '?course=' + encodeURIComponent(course.slug)}>{lesson.title}</Link></li>)}
        </ul> : <p className="text-sm text-muted-foreground">The imported lessons have been removed.</p>)}
      </div>)}
    </CardContent></Card>}
  </main>
}
