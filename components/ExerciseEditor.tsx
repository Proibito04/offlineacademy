'use client'

import { useEffect, useState } from 'react'
import type { ExerciseDefinition } from '@/lib/exercise-types'
import { exerciseError, exerciseRequest, ExerciseRequestError } from '@/lib/exercise-client'
import { inputStyle, formatNames } from '@/components/ExerciseFields'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

type EditorData = { version: number; definition: ExerciseDefinition }
type Part = ExerciseDefinition['questions'][number]['parts'][number]

function Field({ label, value, change, multiline = false }: { label: string; value: string; change: (value: string) => void; multiline?: boolean }) {
  const props = { value, onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change(event.target.value) }
  return <label className="block space-y-1.5"><span className="text-sm font-medium">{label}</span>{multiline ? <Textarea {...props} /> : <Input {...props} />}</label>
}
function Lines({ label, items, change }: { label: string; items: string[]; change: (items: string[]) => void }) {
  return <Field label={`${label} · one per line`} multiline value={items.join('\n')} change={text => change(text.split('\n'))} />
}

function EditPart({ part, update }: { part: Part; update: (part: Part) => void }) {
  return <fieldset className="min-w-0 space-y-3 rounded-lg border p-4">
    <legend className="px-2 text-sm font-semibold">{formatNames[part.type]}</legend>
    <Field label="Instructions" value={part.prompt} multiline change={prompt => update({ ...part, prompt })} />
    <label className="block space-y-1.5"><span className="block text-sm font-medium">Answer key source</span><select className={inputStyle} value={part.keySource} onChange={e => update({ ...part, keySource: e.target.value === 'worksheet' ? 'worksheet' : 'inferred' })}><option value="inferred">AI-inferred key</option><option value="worksheet">Worksheet key</option></select></label>
    {part.type === 'choice' && <><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={part.multiple} onChange={e => update({ ...part, multiple: e.target.checked })} />Allow multiple selections</label><Lines label="Choices" items={part.options} change={options => update({ ...part, options })} /><Lines label="Correct choices" items={part.correct} change={correct => update({ ...part, correct })} /></>}
    {part.type === 'blank' && <Lines label="Accepted answers" items={part.accepted} change={accepted => update({ ...part, accepted })} />}
    {part.type === 'match' && <><Lines label="Prompts" items={part.left} change={left => update({ ...part, left })} /><Lines label="Available matches" items={part.right} change={right => update({ ...part, right })} /><Lines label="Correct matches in prompt order" items={part.correct} change={correct => update({ ...part, correct })} /></>}
    {part.type === 'order' && <><Lines label="Items in starting order" items={part.items} change={items => update({ ...part, items })} /><Lines label="Items in correct order" items={part.correct} change={correct => update({ ...part, correct })} /></>}
    {part.type === 'written' && <><Field label="Grading criteria" value={part.rubric} multiline change={rubric => update({ ...part, rubric })} /><Field label="Example answer" value={part.example} multiline change={example => update({ ...part, example })} /></>}
    <Field label="Correction explanation" value={part.explanation} multiline change={explanation => update({ ...part, explanation })} />
    <Field label="Missing material · leave empty to include this part in scoring" value={part.missingMaterial || ''} change={reason => update({ ...part, missingMaterial: reason || undefined })} />
  </fieldset>
}

export function ExerciseEditor({ url, sourceUrl, onSaved, onDirty, onPractice, opening }: {
  url: string; sourceUrl: string; onSaved: () => void; onDirty: (dirty: boolean) => void
  onPractice: () => void; opening: boolean
}) {
  const [data, setData] = useState<EditorData | null>(null)
  const [index, setIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [conflict, setConflict] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setBusy(true); setData(null); setIndex(0); setError(''); setMessage(''); setConflict(false)
    exerciseRequest<EditorData>(url, 'GET', undefined, controller.signal).then(result => { if (!controller.signal.aborted) { setData(result); onDirty(false) } }).catch(e => { if (!controller.signal.aborted) setError(exerciseError(e)) }).finally(() => { if (!controller.signal.aborted) setBusy(false) })
    return () => controller.abort()
  }, [url, reload, onDirty])

  function edit(definition: ExerciseDefinition) {
    if (!data) return
    onDirty(true); setMessage(''); setData({ ...data, definition })
  }
  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (!data || busy) return
    setBusy(true); setError(''); setMessage('')
    try {
      const saved = await exerciseRequest<EditorData>(url, 'PUT', data)
      setData(saved); setConflict(false); onDirty(false); setMessage(`Version ${saved.version} saved. New attempts use this version.`); onSaved()
    } catch (e) { setError(exerciseError(e)); if (e instanceof ExerciseRequestError && e.status === 409) setConflict(true) }
    finally { setBusy(false) }
  }
  const errorAlert = error && <div role="alert" className="space-y-2 rounded-md border border-destructive/50 p-3 text-sm"><p>{error}</p>{(!data || conflict) && <Button type="button" size="sm" variant="outline" onClick={() => { if (!data || window.confirm('Discard editor changes and load the saved version?')) setReload(value => value + 1) }}>{conflict ? 'Load saved version' : 'Retry'}</Button>}</div>
  if (!data) return <>{errorAlert}{busy && <p role="status">Loading answer key…</p>}</>
  const { definition } = data
  const question = definition.questions[index]
  function editQuestion(value: typeof question) { edit({ ...definition, questions: definition.questions.map((q, i) => i === index ? value : q) }) }
  return <form onSubmit={save} className="space-y-4">
    <h3 className="text-lg font-semibold">Edit questions and answer keys</h3>
    <fieldset disabled={busy || opening} className="min-w-0 space-y-4">
      <Field label="Feedback language" value={definition.feedbackLanguage} change={feedbackLanguage => edit({ ...definition, feedbackLanguage })} />
      <label className="block space-y-1.5"><span className="block text-sm font-medium">Question to edit</span><select className={inputStyle} value={index} onChange={e => setIndex(Number(e.target.value))}>{definition.questions.map((q, i) => <option value={i} key={q.id}>{i + 1}. {q.label}</option>)}</select></label>
      {question && <><Field label="Question label" value={question.label} change={label => editQuestion({ ...question, label })} /><Field label="Question text" value={question.prompt} multiline change={prompt => editQuestion({ ...question, prompt })} />
        <div className="flex flex-wrap items-end gap-4"><label className="space-y-1.5"><span className="block text-sm font-medium">PDF page</span><Input className="w-24" required min={1} type="number" value={question.page || ''} onChange={e => editQuestion({ ...question, page: Number(e.target.value) })} /></label><a href={`${sourceUrl}#page=${question.page}`} target="_blank" rel="noreferrer" className="py-2 text-sm text-primary hover:underline">Open source page</a></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(question.figure)} onChange={e => editQuestion({ ...question, figure: e.target.checked })} />Display the source page alongside this question</label>
        {question.parts.map((part, i) => <EditPart key={part.id} part={part} update={updated => editQuestion({ ...question, parts: question.parts.map((p, j) => i === j ? updated : p) })} />)}
      </>}
    </fieldset>
    {errorAlert}{message && <p role="status" className="text-sm">{message}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={busy || opening || conflict}>{busy ? 'Saving…' : 'Save new version'}</Button>
      {message && definition.questions.some(q => q.parts.some(part => !part.missingMaterial)) && <Button type="button" disabled={busy || opening} variant="outline" onClick={onPractice}>Practice updated version</Button>}
    </div>
  </form>
}
