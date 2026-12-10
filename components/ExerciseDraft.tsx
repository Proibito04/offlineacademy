'use client'

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { exerciseError, exerciseRequest, ExerciseRequestError, mergeDraft, type DraftConflict } from '@/lib/exercise-client'
import type { AttemptView, ExerciseAnswers } from '@/lib/exercise-types'
import { hasAnswer } from '@/components/ExerciseFields'
import { ExerciseQuestions } from '@/components/ExerciseQuestions'

export type DraftHandle = { flush: () => Promise<boolean> }
type Props = { initial: AttemptView; url: string; sourceUrl: string; pageImageBase: string; onSubmitted: (view: AttemptView) => void; onBusy: (busy: boolean) => void; disabled: boolean }

export const ExerciseDraft = forwardRef<DraftHandle, Props>(function ExerciseDraft({ initial, url, sourceUrl, pageImageBase, onSubmitted, onBusy, disabled }, ref) {
  const server = useRef(initial)
  const answers = useRef(initial.answers)
  const pendingWrite = useRef<Promise<boolean> | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const conflictRef = useRef<DraftConflict | null>(null)
  const [values, setValues] = useState(initial.answers)
  const [conflict, setConflict] = useState<DraftConflict | null>(null)
  const [saveState, setSaveState] = useState('Saved on server')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [confirmIncomplete, setConfirmIncomplete] = useState(false)
  const submitLock = useRef(false)

  const resolveChanges = useCallback(async () => {
    const latest = await exerciseRequest<AttemptView>(url)
    const merged = mergeDraft(server.current.answers, answers.current, latest.answers)
    if (latest.status !== 'draft' || merged.conflict) {
      conflictRef.current = { latest, merged: merged.answers }
      setConflict(conflictRef.current)
      setSaveState('Changes need review')
      return false
    }
    server.current = latest
    answers.current = merged.answers
    setValues(merged.answers)
    return true
  }, [url])

  const flush = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current)
    if (conflictRef.current) return Promise.resolve(false)
    if (pendingWrite.current) return pendingWrite.current
    if (answers.current === server.current.answers) return Promise.resolve(true)
    const save = async () => {
      try {
        setSaveState('Saving…')
        setError('')
        while (answers.current !== server.current.answers) {
          const snapshot = answers.current
          let saved: AttemptView
          try { saved = await exerciseRequest(url, 'PATCH', { revision: server.current.revision, answers: snapshot }) }
          catch (e) {
            if (!(e instanceof ExerciseRequestError) || e.status !== 409) throw e
            if (!await resolveChanges()) return false
            continue
          }
          server.current = saved
          if (answers.current === snapshot) answers.current = saved.answers
        }
        setSaveState('Saved on server')
        return true
      } catch (e) {
        setSaveState('Unsaved changes')
        setError(exerciseError(e))
        return false
      }
    }
    pendingWrite.current = save().finally(() => { pendingWrite.current = null })
    return pendingWrite.current
  }, [url, resolveChanges])
  useImperativeHandle(ref, () => ({ flush }), [flush])

  useEffect(() => {
    const onHidden = () => { if (document.visibilityState === 'hidden') void flush() }
    const warn = (event: BeforeUnloadEvent) => {
      if (answers.current !== server.current.answers) { event.preventDefault(); event.returnValue = '' }
    }
    document.addEventListener('visibilitychange', onHidden)
    window.addEventListener('beforeunload', warn)
    return () => { document.removeEventListener('visibilitychange', onHidden); window.removeEventListener('beforeunload', warn); void flush() }
  }, [flush])

  function edit(id: string, value: string | string[]) {
    if (disabled || submitLock.current || conflictRef.current) return
    answers.current = { ...answers.current, [id]: value }
    setValues(answers.current)
    setConfirmIncomplete(false)
    setSaveState('Saving…')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { void flush() }, 350)
  }

  async function submit() {
    if (submitLock.current) return
    submitLock.current = true
    onBusy(true)
    setSubmitting(true)
    setError('')
    try {
      if (!await flush()) return
      const saved = await exerciseRequest<AttemptView>(url, 'POST', { action: 'submit', revision: server.current.revision, answers: answers.current })
      onSubmitted(saved)
    } catch (e) {
      if (e instanceof ExerciseRequestError && e.status === 409) {
        try { if (await resolveChanges()) setError('Answers changed on another device. Review your answers and submit again.') }
        catch (readError) { setError(exerciseError(readError)) }
      } else setError(exerciseError(e))
    } finally { submitLock.current = false; setSubmitting(false); onBusy(false) }
  }

  function resolveConflict(keepMine: boolean) {
    const found = conflictRef.current
    if (!found) return
    server.current = found.latest
    answers.current = keepMine ? found.merged : found.latest.answers
    setValues(answers.current)
    setConflict(null)
    conflictRef.current = null
    setError('')
    if (found.latest.status !== 'draft') { onSubmitted(found.latest); return }
    setSaveState(keepMine ? 'Saving…' : 'Saved on server')
    if (keepMine) void flush()
  }

  const parts = initial.definition.questions.flatMap(q => q.parts).filter(p => !p.missingMaterial)
  const answered = parts.filter(p => hasAnswer(p, values[p.id])).length
  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm"><span>{answered} of {parts.length} parts answered · Version {initial.version}</span><span role="status" className="text-muted-foreground">{saveState}</span></div>
    {!!conflict && <div role="alert" className="space-y-3 rounded-md border p-4">
      <p>{conflict.latest.status === 'draft' ? 'Another device edited the same answer. Choose which changes to save.' : 'This attempt was submitted on another device. Your unsaved answers are still visible below.'}</p>
      <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => resolveConflict(false)}>{conflict.latest.status === 'draft' ? 'Use server answers' : 'Open submitted attempt'}</Button>{conflict.latest.status === 'draft' && <Button size="sm" onClick={() => resolveConflict(true)}>Keep my edits</Button>}</div>
    </div>}
    {error && <div role="alert" className="space-y-2 rounded-md border border-destructive/50 p-3 text-sm"><p>{error}</p>{saveState === 'Unsaved changes' && <Button size="sm" variant="outline" onClick={() => void flush()}>Retry saving</Button>}</div>}
    <ExerciseQuestions definition={initial.definition} answers={values} sourceUrl={sourceUrl} pageImageBase={pageImageBase} onChange={edit} disabled={disabled || submitting || !!conflict} />
    {confirmIncomplete && <p role="alert" className="text-sm">{parts.length - answered} unanswered {parts.length - answered === 1 ? 'part will' : 'parts will'} count as incorrect.</p>}
    <div className="flex flex-wrap gap-2"><Button disabled={disabled || submitting || !!conflict || parts.length === 0} onClick={() => { if (answered < parts.length && !confirmIncomplete) setConfirmIncomplete(true); else void submit() }}>{submitting ? 'Submitting attempt…' : confirmIncomplete ? 'Submit with unanswered parts' : 'Submit attempt'}</Button>
      {confirmIncomplete && <Button variant="outline" disabled={submitting} onClick={() => setConfirmIncomplete(false)}>Keep practicing</Button>}
    </div>
  </div>
})
