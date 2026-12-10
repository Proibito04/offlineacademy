import type { ExerciseModelCatalog } from '@/lib/exercise-ai'

export async function loadExerciseModelCatalog(signal?: AbortSignal): Promise<ExerciseModelCatalog> {
  const response = await fetch('/api/chatgpt/models', { cache: 'no-store', signal })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new Error(data?.error || 'Could not load ChatGPT exercise models.')
  return data
}
