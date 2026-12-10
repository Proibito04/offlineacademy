import type { AttemptView, ExerciseAnswers } from '@/lib/exercise-types'

export class ExerciseRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export async function exerciseRequest<T>(url: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { method, cache: 'no-store', signal, ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new ExerciseRequestError(data?.error || 'The exercise could not be loaded or saved. Please try again.', response.status)
  return data as T
}

export function exerciseError(error: unknown) {
  return error instanceof Error ? error.message : 'The exercise could not be loaded or saved. Please try again.'
}

/** Preserve edits from both devices when they changed different answer parts. */
export function mergeDraft(base: ExerciseAnswers, local: ExerciseAnswers, remote: ExerciseAnswers) {
  const answers = { ...remote }
  let conflict = false
  for (const [id, value] of Object.entries(local)) {
    const original = JSON.stringify(base[id])
    const mine = JSON.stringify(value)
    if (original === mine) continue
    const theirs = JSON.stringify(remote[id])
    if (theirs !== original && theirs !== mine) conflict = true
    answers[id] = value
  }
  return { answers, conflict }
}

export type DraftConflict = { latest: AttemptView; merged: ExerciseAnswers }
