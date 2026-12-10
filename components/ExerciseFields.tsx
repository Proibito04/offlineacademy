'use client'

import { useId, useState } from 'react'
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import type { ExerciseAnswers, PracticePart } from '@/lib/exercise-types'

export const formatNames = { choice: 'Multiple choice', blank: 'Fill in the blank', match: 'Matching', order: 'Ordering', written: 'Written answer' }
export const inputStyle = 'min-h-10 max-w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground'

export function hasAnswer(part: PracticePart, value?: string | string[]) {
  if (typeof value === 'string') return Boolean(value.trim())
  if (!value?.length) return false
  return part.type === 'match' ? value.length === part.left.length && value.every(Boolean) : true
}

export function displayAnswer(part: PracticePart, answer?: string | string[]) {
  if (part.type === 'match' && Array.isArray(answer)) return part.left.map((left, index) => `${left} → ${answer[index] || '—'}`).join('\n')
  return Array.isArray(answer) ? answer.join(part.type === 'order' ? ' → ' : '\n') || 'No answer' : answer?.trim() || 'No answer'
}

export function ExerciseField({ part, value, onChange, disabled }: {
  part: PracticePart; value?: ExerciseAnswers[string]; onChange: (value: string | string[]) => void; disabled: boolean
}) {
  const id = useId()
  const [picked, setPicked] = useState<string | null>(null)
  const selected = Array.isArray(value) ? value : []
  if (part.type === 'blank' || part.type === 'written') {
    const props = { disabled, 'aria-label': part.prompt || formatNames[part.type], value: typeof value === 'string' ? value : '', onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(e.target.value) }
    return part.type === 'blank' ? <Input {...props} autoComplete="off" /> : <Textarea {...props} rows={4} />
  }
  if (part.type === 'choice') return <div className="space-y-2">
    {part.multiple && <p className="text-xs text-muted-foreground">Select all that apply.</p>}
    {part.options.map((option, i) => <label key={i} className="flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5">
      <input className="mt-1 accent-primary" name={id} type={part.multiple ? 'checkbox' : 'radio'} disabled={disabled} checked={selected.includes(option)} onChange={event => {
        if (!part.multiple) onChange([option])
        else onChange(event.target.checked ? [...selected, option] : selected.filter(item => item !== option))
      }} />
      <span className="whitespace-pre-wrap break-words">{option}</span>
    </label>)}
  </div>
  if (part.type === 'match') {
    const assign = (index: number, item: string) => {
      if (disabled || (item && !part.right.includes(item))) return
      onChange(part.left.map((_, i) => i === index ? item : selected[i] || ''))
      setPicked(null)
    }
    return <div className="space-y-3">
      <p className="text-xs text-muted-foreground">Drag a match onto its row, or choose from each list.</p>
      <div className="flex flex-wrap gap-2">{part.right.map((item, index) => <span key={index} draggable={!disabled} onDragStart={e => { e.dataTransfer.setData('text/plain', `${id}:${index}`); setPicked(item) }} onDragEnd={() => setPicked(null)} className="flex cursor-grab items-center gap-1 rounded border bg-muted px-2 py-1 text-sm"><GripVertical aria-hidden="true" className="h-3 w-3" />{item}</span>)}</div>
      {part.left.map((item, index) => <label key={index} className="grid items-center gap-2 rounded-md border p-3 sm:grid-cols-2" onDragOver={e => { if (picked !== null) e.preventDefault() }} onDrop={e => {
        e.preventDefault()
        if (picked !== null && e.dataTransfer.getData('text/plain').startsWith(`${id}:`)) assign(index, picked)
      }}>
        <span id={`${id}-${index}`} className="whitespace-pre-wrap break-words text-sm">{item}</span>
        <select aria-labelledby={`${id}-${index}`} className={inputStyle} value={selected[index] || ''} disabled={disabled} onChange={e => assign(index, e.target.value)}><option value="">Choose a match</option>{part.right.map((right, i) => <option key={i}>{right}</option>)}</select>
      </label>)}
    </div>
  }
  const items = selected.length ? selected : part.items
  const move = (from: number, to: number) => {
    if (disabled || from < 0 || from >= items.length || to < 0 || to >= items.length || from === to) return
    const next = [...items]
    next.splice(to, 0, ...next.splice(from, 1))
    onChange(next)
    setPicked(null)
  }
  return <div className="space-y-2">
    <p className="text-xs text-muted-foreground">Drag the items or use the arrow buttons to put them in order.</p>
    <ol className="space-y-2">{items.map((item, index) => <li key={item} draggable={!disabled} onDragStart={e => { setPicked(item); e.dataTransfer.setData('text/plain', `${id}:${index}`) }} onDragEnd={() => setPicked(null)} onDragOver={e => { if (picked !== null) e.preventDefault() }} onDrop={e => { e.preventDefault(); if (picked !== null && e.dataTransfer.getData('text/plain').startsWith(`${id}:`)) move(items.indexOf(picked), index) }} className="flex items-center gap-2 rounded-md border p-2 text-sm">
      <GripVertical aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{index + 1}. {item}</span>
      <Button type="button" variant="outline" size="icon" className="h-9 w-9 shrink-0" disabled={disabled || index === 0} aria-label={`Move ${item} up`} onClick={() => move(index, index - 1)}><ArrowUp className="h-4 w-4" /></Button>
      <Button type="button" variant="outline" size="icon" className="h-9 w-9 shrink-0" disabled={disabled || index === items.length - 1} aria-label={`Move ${item} down`} onClick={() => move(index, index + 1)}><ArrowDown className="h-4 w-4" /></Button>
    </li>)}</ol>
    {!selected.length && <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => onChange([...items])}>Use this order</Button>}
  </div>
}
