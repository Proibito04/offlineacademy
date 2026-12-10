import { createHash } from 'node:crypto'
import { z } from 'zod'
import type {
  ExerciseAnswers, ExerciseDefinition, ExercisePart, PartResult, PracticeDefinition, PracticePart,
} from '@/lib/exercise-types'

export class ExerciseError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

function shuffled(items: string[], seed: string) {
  return items.map(value => ({
    value, key: createHash('sha256').update(seed).update('\0').update(value).digest('hex'),
  })).sort((a, b) => a.key.localeCompare(b.key)).map(item => item.value)
}

function practicePart(part: ExercisePart, seed: string): PracticePart {
  const { id, prompt, missingMaterial } = part
  const base = { id, prompt, missingMaterial }
  switch (part.type) {
    case 'choice': return { ...base, type: 'choice', multiple: part.multiple, options: part.options }
    case 'blank': return { ...base, type: 'blank' }
    case 'written': return { ...base, type: 'written' }
    case 'order': return { ...base, type: 'order', items: shuffled(part.items, seed + id) }
    case 'match': return { ...base, type: 'match', left: part.left, right: shuffled(part.right, seed + id) }
  }
}

export function practiceDefinition(definition: ExerciseDefinition, seed: string): PracticeDefinition {
  return { ...definition, questions: definition.questions.map(q => ({
    ...q, parts: q.parts.map(p => practicePart(p, seed)),
  })) }
}

export function scorableParts(definition: ExerciseDefinition) {
  return definition.questions.flatMap(question => question.parts).filter(part => !part.missingMaterial)
}

export function validateAnswers(definition: ExerciseDefinition, answers: ExerciseAnswers) {
  const parts = new Map(scorableParts(definition).map(p => [p.id, p]))
  for (const [id, value] of Object.entries(answers)) {
    const part = parts.get(id)
    if (!part) throw new ExerciseError('Unknown or unavailable answer part.')
    let valid: boolean
    switch (part.type) {
      case 'blank':
      case 'written': valid = typeof value === 'string'; break
      case 'choice': valid = Array.isArray(value) && (part.multiple || value.length <= 1)
        && new Set(value).size === value.length && value.every(item => part.options.includes(item)); break
      case 'match': valid = Array.isArray(value) && value.length <= part.left.length
        && value.every(item => item === '' || part.right.includes(item)); break
      case 'order': valid = Array.isArray(value) && new Set(value).size === value.length
        && value.every(item => part.items.includes(item)); break
    }
    if (!valid) throw new ExerciseError('An answer does not match its exercise format.')
  }
}

function expectedAnswer(part: ExercisePart) {
  switch (part.type) {
    case 'choice': return part.correct.join('\n')
    case 'blank': return part.accepted.join(' / ')
    case 'match': return part.left.map((left, index) => left + ' → ' + part.correct[index]).join('\n')
    case 'order': return part.correct.join(' → ')
    case 'written': return part.example
  }
}

export function objectiveResults(definition: ExerciseDefinition, answers: ExerciseAnswers) {
  const results: Record<string, PartResult> = {}
  for (const part of scorableParts(definition)) {
    const value = answers[part.id]
    let correct = false
    if (part.type === 'written') {
      if (typeof value === 'string' && value.trim()) continue
    } else if (part.type === 'blank') {
      const normalize = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ')
      correct = typeof value === 'string' && part.accepted.some(answer => normalize(answer) === normalize(value))
    } else if (Array.isArray(value) && value.length === part.correct.length) {
      correct = part.type === 'choice'
        ? part.correct.every(answer => value.includes(answer))
        : part.correct.every((answer, index) => answer === value[index])
    }
    results[part.id] = { correct, expected: expectedAnswer(part), feedback: part.explanation }
  }
  return results
}

export function writtenTasks(definition: ExerciseDefinition, answers: ExerciseAnswers, results: Record<string, PartResult>) {
  return definition.questions.flatMap(question => question.parts.flatMap(part => {
    if (part.type !== 'written' || part.missingMaterial || results[part.id]) return []
    // A justification can refer to an option selected under the same question.
    return [{ id: part.id, question: question.prompt, part: part.prompt, rubric: part.rubric, example: part.example,
      response: answers[part.id], context: question.parts.filter(other => other.id !== part.id).map(other => ({
        prompt: other.prompt, options: other.type === 'choice' ? other.options : undefined, response: answers[other.id],
      })) }]
  }))
}

const verdictsSchema = z.object({ results: z.array(z.object({
  id: z.string(), correct: z.boolean(), feedback: z.string().trim().min(1).max(10_000),
})) })

export function readVerdicts(raw: string, tasks: ReturnType<typeof writtenTasks>) {
  const input = raw.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, '').replace(/\s*\x60\x60\x60$/, '')
  const { results } = verdictsSchema.parse(JSON.parse(input))
  const byId = new Map(results.map(result => [result.id, result]))
  if (results.length !== tasks.length || byId.size !== tasks.length || tasks.some(task => !byId.has(task.id))) {
    throw new ExerciseError('The correction was incomplete. Retry grading this attempt.', 502)
  }
  return Object.fromEntries(tasks.map(task => {
    const verdict = byId.get(task.id)!
    return [task.id, { correct: verdict.correct, expected: task.example, feedback: verdict.feedback }]
  }))
}
