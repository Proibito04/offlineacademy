'use client'

import { useEffect, useState } from 'react'
import { Label } from '@/components/ui/label'
import { ExerciseModelSelect } from '@/components/ExerciseModelSelect'
import type { ExerciseModelCatalog } from '@/lib/exercise-ai'
import { loadExerciseModelCatalog } from '@/lib/exercise-model-client'

export function WorksheetModelField({ value, onChange, disabled }: {
  value: string | null; onChange: (value: string | null) => void; disabled: boolean
}) {
  const [catalog, setCatalog] = useState<ExerciseModelCatalog | null>(null)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    loadExerciseModelCatalog(controller.signal)
      .then(data => { if (!controller.signal.aborted) setCatalog(data) })
      .catch(cause => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load models.')
      })
    return () => controller.abort()
  }, [reload])
  const preferred = catalog?.selected ?? catalog?.defaultModel
  const name = catalog?.models.find(model => model.slug === preferred)?.name ?? preferred
  return <div className="space-y-2">
    <Label htmlFor="worksheet-model">Generation model</Label>
    {catalog ? <ExerciseModelSelect id="worksheet-model" catalog={catalog} value={value}
      defaultLabel={name ? 'Use settings default · ' + name : 'Use settings default'} disabled={disabled} onChange={onChange} />
      : <select id="worksheet-model" disabled className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"><option>{error ? 'Use settings default' : 'Loading models…'}</option></select>}
    {error && <p role="status" className="text-sm text-muted-foreground">{error}{' '}
      <button type="button" className="underline" disabled={disabled} onClick={() => setReload(count => count + 1)}>Reload models</button>
    </p>}
  </div>
}
