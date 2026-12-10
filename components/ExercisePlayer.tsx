'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import type { AttemptSummary, AttemptView, ExerciseOverview } from '@/lib/exercise-types'
import { exerciseError, exerciseRequest } from '@/lib/exercise-client'
import { ExerciseDraft, type DraftHandle } from '@/components/ExerciseDraft'
import { ExerciseEditor } from '@/components/ExerciseEditor'
import { formatNames } from '@/components/ExerciseFields'
import { ExerciseQuestions } from '@/components/ExerciseQuestions'

type Tab = 'practice' | 'history' | 'editor'

function percent(value: number | null) { return value === null ? '—' : `${Math.round(value)}%` }
function score(attempt: AttemptSummary) { return percent(attempt.total ? 100 * attempt.correct / attempt.total : null) }
function date(value: string) { return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) }

function AttemptHistory({ overview, open, busy }: { overview: ExerciseOverview; open: (id: string) => void; busy: boolean }) {
  const { attempts, stats } = overview
  return <section className="space-y-4" aria-label="Attempt history">
    <h3 className="text-lg font-semibold">Attempt history</h3>
    <dl className="grid grid-cols-3 gap-3">{(['best', 'latest', 'average'] as const).map(key => <div key={key} className="rounded-md border p-3"><dt className="text-xs capitalize text-muted-foreground">{key} score</dt><dd className="mt-1 font-semibold tabular-nums">{percent(stats[key])}</dd></div>)}</dl>
    <ul className="divide-y rounded-lg border">{attempts.map((a, i) => <li key={a.id}><button type="button" disabled={busy} onClick={() => open(a.id)} className="flex w-full flex-wrap items-center justify-between gap-2 p-3 text-left hover:bg-accent focus-visible:outline focus-visible:outline-primary">
      <span><span className="block font-medium">Attempt {attempts.length - i}</span><span className="text-xs text-muted-foreground">{date(a.submittedAt || a.createdAt)} · Version {a.version}</span></span>
      <span className="text-sm">{a.status === 'draft' ? 'Resume draft' : a.status === 'pending' ? `Awaiting correction · ${a.graded}/${a.total} graded` : `${a.correct}/${a.total} correct · ${score(a)}`}</span>
    </button></li>)}</ul>
  </section>
}

function AttemptResults({ attempt, sourceUrl, pageImageBase, retry, busy }: { attempt: AttemptView; sourceUrl: string; pageImageBase: string; retry: () => void; busy: boolean }) {
  const breakdown = new Map<string, { correct: number; total: number; graded: number }>()
  for (const q of attempt.definition.questions) for (const part of q.parts) {
    if (part.missingMaterial) continue
    const name = formatNames[part.type]
    const group = breakdown.get(name) || { correct: 0, total: 0, graded: 0 }
    group.total++
    const result = attempt.results[part.id]
    if (result) { group.graded++; if (result.correct) group.correct++ }
    breakdown.set(name, group)
  }
  return <section className="space-y-5" aria-label="Attempt results">
    <div className="space-y-3 rounded-lg border bg-card p-4">
      <h3 className="text-lg font-semibold">{attempt.status === 'pending' ? 'Corrections in progress' : 'Attempt results'}</h3>
      <p className="text-2xl font-semibold tabular-nums">{attempt.status === 'pending' ? `${attempt.correct} correct so far` : `${attempt.correct} of ${attempt.total} correct · ${score(attempt)}`}</p>
      <p className="text-sm text-muted-foreground">{date(attempt.submittedAt || attempt.createdAt)} · Version {attempt.version}</p>
      <dl className="divide-y border-y text-sm">{Array.from(breakdown, ([name, group]) => <div key={name} className="flex items-baseline justify-between gap-2 py-2"><dt>{name}</dt><dd>{group.correct}/{group.total} correct{group.graded < group.total ? ` · ${group.total - group.graded} pending` : ''}</dd></div>)}</dl>
      {attempt.status === 'pending' && <><p className="text-sm">{attempt.graded} of {attempt.total} parts graded. Your submitted answers are saved.</p>{attempt.error && <p role="status" className="text-sm text-muted-foreground">{attempt.error}</p>}<Button size="sm" disabled={busy} onClick={retry}>{busy ? 'Checking corrections…' : 'Retry grading'}</Button></>}
    </div>
    <ExerciseQuestions definition={attempt.definition} answers={attempt.answers} results={attempt.results} sourceUrl={sourceUrl} pageImageBase={pageImageBase} />
  </section>
}

export function ExercisePlayer({ lessonId, title }: { lessonId: string; title: string }) {
  const url = `/api/exercises/${encodeURIComponent(lessonId)}`
  const router = useRouter()
  const draft = useRef<DraftHandle>(null)
  const editorDirty = useRef(false)
  const [overview, setOverview] = useState<ExerciseOverview | null>(null)
  const [attempt, setAttempt] = useState<AttemptView | null>(null)
  const [tab, setTab] = useState<Tab>('practice')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)

  const syncOverview = useCallback(async () => { const data = await exerciseRequest<ExerciseOverview>(url); setOverview(data); return data }, [url])
  const onDirty = useCallback((changed: boolean) => { editorDirty.current = changed }, [])
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      setError(''); setBusy(true)
      try {
        const data = await exerciseRequest<ExerciseOverview>(url, 'GET', undefined, controller.signal)
        if (!controller.signal.aborted) setOverview(data)
        const id = data.activeId || data.attempts[0]?.id
        if (!id && !data.definition.questions.some(q => q.parts.some(part => !part.missingMaterial))) return
        const view = id ? await exerciseRequest<AttemptView>(`${url}/attempts/${id}`, 'GET', undefined, controller.signal) : await exerciseRequest<AttemptView>(`${url}/attempts`, 'POST', { latest: false }, controller.signal)
        const current = id ? data : await exerciseRequest<ExerciseOverview>(url, 'GET', undefined, controller.signal)
        if (!controller.signal.aborted) { setOverview(current); setAttempt(view) }
      } catch (e) { if (!controller.signal.aborted) setError(exerciseError(e)) }
      finally { if (!controller.signal.aborted) setBusy(false) }
    }
    void load()
    return () => controller.abort()
  }, [url, reload])

  async function navigate(next: Tab, id?: string, start?: 'resume' | 'latest') {
    if (busy) return
    if (tab === 'editor' && editorDirty.current && !window.confirm('Discard unsaved exercise edits?')) return
    setBusy(true); setError('')
    try {
      if (draft.current && !await draft.current.flush()) return
      if (next === 'practice' && start) {
        const view = await exerciseRequest<AttemptView>(`${url}/attempts`, 'POST', { latest: start === 'latest' })
        setAttempt(view)
      } else if (next === 'practice') {
        const latest = await syncOverview()
        const chosen = id || latest.activeId || latest.attempts[0]?.id
        if (chosen) setAttempt(await exerciseRequest<AttemptView>(`${url}/attempts/${chosen}`))
      }
      editorDirty.current = false; setTab(next)
      if (next === 'history' || start) await syncOverview()
    } catch (e) { setError(exerciseError(e)) }
    finally { setBusy(false) }
  }
  function showResult(view: AttemptView) {
    setAttempt(view); setTab('practice')
    if (view.status === 'graded') router.refresh()
    void syncOverview().catch(e => setError(exerciseError(e)))
  }
  async function grade() {
    if (busy || !attempt) return
    setBusy(true); setError('')
    try { showResult(await exerciseRequest<AttemptView>(`${url}/attempts/${attempt.id}`, 'POST', { action: 'retry' })) }
    catch (e) { setError(exerciseError(e)) }
    finally { setBusy(false) }
  }
  if (!overview) return <div className="mx-auto max-w-3xl p-4">{error ? <div role="alert" className="space-y-3"><p>{error}</p><Button variant="outline" disabled={busy} onClick={() => setReload(i => i + 1)}>Retry loading exercise</Button></div> : <p role="status" className="text-muted-foreground">Opening exercise…</p>}</div>
  return <div className="mx-auto max-w-3xl space-y-5">
    <header className="space-y-3"><h2 className="break-words text-2xl font-semibold">{title}</h2>
      <nav aria-label="Exercise views" className="flex flex-wrap gap-2">{([['practice', !attempt || attempt.status === 'draft' ? 'Practice' : 'Results'], ['history', 'Attempt history'], ['editor', 'Edit answer key']] as const).map(([name, label]) => <Button key={name} type="button" size="sm" variant={tab === name ? 'secondary' : 'outline'} aria-current={tab === name ? 'page' : undefined} disabled={busy} onClick={() => { if (tab !== name) void navigate(name) }}>{label}</Button>)}</nav>
    </header>
    {error && <p role="alert" className="rounded-md border border-destructive/50 p-3 text-sm">{error}</p>}
    {tab === 'history' && <AttemptHistory overview={overview} busy={busy} open={id => void navigate('practice', id)} />}
    {tab === 'editor' && <ExerciseEditor url={`${url}/editor`} sourceUrl={overview.sourceUrl} onDirty={onDirty} onSaved={() => { void syncOverview().catch(e => setError(exerciseError(e))) }} onPractice={() => void navigate('practice', undefined, 'latest')} opening={busy} />}
    {tab === 'practice' && !attempt && (busy ? <p role="status">Opening exercise…</p> : overview.definition.questions.some(q => q.parts.some(part => !part.missingMaterial))
      ? <Button onClick={() => void navigate('practice', undefined, 'resume')}>Start practice</Button>
      : <><p className="text-sm">Every part needs additional material. Use the editor to resolve the flagged questions.</p><ExerciseQuestions definition={overview.definition} answers={{}} sourceUrl={overview.sourceUrl} pageImageBase={overview.pageImageBase} /></>)}
    {tab === 'practice' && attempt && (attempt.status === 'draft' ? <>
      {attempt.version < overview.version && overview.definition.questions.some(q => q.parts.some(part => !part.missingMaterial)) && <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3">
        <p className="text-sm">Version {overview.version} is available. You can resume this draft from attempt history.</p>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void navigate('practice', undefined, 'latest')}>Practice updated version</Button>
      </div>}
      <ExerciseDraft key={attempt.id} ref={draft} initial={attempt} url={`${url}/attempts/${attempt.id}`} sourceUrl={overview.sourceUrl} pageImageBase={overview.pageImageBase} onSubmitted={showResult} onBusy={setBusy} disabled={busy} /></> : <>
      <Button disabled={busy} onClick={() => void navigate('practice', undefined, 'resume')}>{overview.activeId ? 'Resume current attempt' : 'Try again'}</Button>
      <AttemptResults key={attempt.id} attempt={attempt} sourceUrl={overview.sourceUrl} pageImageBase={overview.pageImageBase} busy={busy} retry={() => void grade()} />
    </>)}
  </div>
}
