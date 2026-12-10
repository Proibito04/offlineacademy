'use client'

import { useState } from 'react'
import { Check, CheckCircle2, CircleDot, ExternalLink, Minus, XCircle } from 'lucide-react'
import type { AttemptView, ExerciseAnswers, PracticeDefinition, PracticeQuestion } from '@/lib/exercise-types'
import { Button } from '@/components/ui/button'
import { ExerciseField, displayAnswer, hasAnswer, inputStyle } from '@/components/ExerciseFields'

function answerStatus(question: PracticeQuestion, answers: ExerciseAnswers) {
  const parts = question.parts.filter(part => !part.missingMaterial)
  if (!parts.length) return 'Excluded from scoring'
  if (parts.every(part => hasAnswer(part, answers[part.id]))) return 'Answered'
  const started = parts.some(part => {
    const value = answers[part.id]
    return Array.isArray(value) ? value.some(Boolean) : Boolean(value?.trim())
  })
  return started ? 'Partially answered' : 'Unanswered'
}

const statusIcons = { 'Answered': Check, 'Partially answered': CircleDot, 'Excluded from scoring': Minus, 'Unanswered': null }

export function ExerciseQuestions({ definition, answers, sourceUrl, pageImageBase, onChange, results, disabled = false }: {
  definition: PracticeDefinition; answers: ExerciseAnswers; sourceUrl: string; pageImageBase: string; disabled?: boolean
  onChange?: (id: string, value: string | string[]) => void; results?: AttemptView['results']
}) {
  const [index, setIndex] = useState(0)
  const current = definition.questions[index]
  if (!current) return <p>This worksheet section has no questions.</p>
  const source = `${sourceUrl}#page=${current.page}`
  const statuses = definition.questions.map(q => answerStatus(q, answers))
  return <section className="space-y-4" aria-label={results ? 'Review questions' : 'Practice questions'}>
    <nav aria-label="Question navigation" className="space-y-2">
      <p className="text-sm font-medium" aria-live="polite">Question {index + 1} of {definition.questions.length} · {statuses[index]}</p>
      {definition.questions.length <= 20 ? <div className="flex flex-wrap gap-2">{definition.questions.map((q, i) => {
        const Icon = statusIcons[statuses[i]]
        const label = `Question ${i + 1} · ${q.label} · ${statuses[i]}`
        return <Button key={q.id} type="button" variant={i === index ? 'default' : 'outline'} size="sm"
          className="min-h-10 min-w-10 gap-1 px-2.5 tabular-nums" aria-current={i === index ? 'step' : undefined}
          aria-label={label} title={label} onClick={() => setIndex(i)}>
          {i + 1}{Icon && <Icon aria-hidden="true" className="h-3.5 w-3.5" />}
        </Button>
      })}</div> : <select aria-label="Go to question" className={`${inputStyle} w-full`} value={index} onChange={event => setIndex(Number(event.target.value))}>
        {definition.questions.map((q, i) => <option value={i} key={q.id}>{i + 1}. {q.label} · {statuses[i]}</option>)}
      </select>}
    </nav>
    <article key={current.id} className="space-y-5 rounded-lg border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2"><h3 className="text-lg font-semibold">{current.label}</h3><a href={source} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-primary underline-offset-2 hover:underline">PDF page {current.page}<ExternalLink className="h-3.5 w-3.5" /></a></div>
      {current.prompt && <p className="whitespace-pre-wrap break-words leading-relaxed">{current.prompt}</p>}
      {current.figure && <a className="block" href={source} target="_blank" rel="noreferrer"><img loading="lazy" src={`${pageImageBase}/${current.page}`} alt={`Original worksheet figure and notation on PDF page ${current.page}`} className="max-h-[34rem] max-w-full rounded border object-contain" /></a>}
      {current.parts.map((part, i) => <fieldset key={part.id} className="min-w-0 space-y-3 border-t pt-4">
        <legend className={part.prompt.trim() && part.prompt.trim() === current.prompt.trim()
          ? 'sr-only' : 'max-w-full whitespace-pre-wrap break-words pr-2 text-sm font-medium'}>{part.prompt || `Answer ${i + 1}`}</legend>
        {part.missingMaterial ? <p className="rounded border border-dashed p-3 text-sm text-muted-foreground">Excluded from scoring · {part.missingMaterial}</p> : results ? <div className="space-y-2 text-sm">
          <p className="text-muted-foreground">Your answer</p><p className="whitespace-pre-wrap break-words">{displayAnswer(part, answers[part.id])}</p>
          {results[part.id] ? <div className="space-y-2 rounded-md bg-muted/50 p-3">
            <p className="flex items-center gap-2 font-semibold">{results[part.id].correct ? <CheckCircle2 className="h-4 w-4 text-emerald-500" /> : <XCircle className="h-4 w-4 text-destructive" />}{results[part.id].correct ? 'Correct' : 'Incorrect'}</p>
            {results[part.id].expected && <div><p className="text-xs font-medium text-muted-foreground">Expected answer</p><p className="whitespace-pre-wrap break-words">{results[part.id].expected}</p></div>}
            {results[part.id].feedback && <p className="whitespace-pre-wrap break-words">{results[part.id].feedback}</p>}
          </div> : <p className="text-muted-foreground">Awaiting correction</p>}
        </div> : onChange && <ExerciseField part={part} value={answers[part.id]} onChange={value => onChange(part.id, value)} disabled={disabled} />}
      </fieldset>)}
    </article>
    {definition.questions.length > 1 && <div className="flex justify-between gap-3">
      <Button type="button" size="sm" variant="ghost" disabled={index === 0} onClick={() => setIndex(i => i - 1)}>Previous question</Button>
      <Button type="button" size="sm" variant="secondary" disabled={index === definition.questions.length - 1} onClick={() => setIndex(i => i + 1)}>Next question</Button>
    </div>}
  </section>
}
