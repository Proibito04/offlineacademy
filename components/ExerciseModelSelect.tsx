'use client'

import type { ExerciseModelCatalog } from '@/lib/exercise-ai'

export function ExerciseModelSelect({ id, catalog, value, onChange, defaultLabel, disabled = false }: {
  id: string; catalog: ExerciseModelCatalog; value: string | null; onChange: (slug: string | null) => void; defaultLabel: string; disabled?: boolean
}) {
  const absent = value && !catalog.models.some(m => m.slug === value)
  return <select id={id} className="w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm" disabled={disabled}
    value={value ?? ''} onChange={event => onChange(event.target.value || null)}>
    <option value="">{defaultLabel}</option>
    {absent && <option value={value!} disabled>{value} (unavailable)</option>}
    {catalog.models.map(model => <option key={model.slug} value={model.slug} disabled={!model.compatible}>
      {model.name}{model.compatible ? '' : ' (no PDF support)'}
    </option>)}
  </select>
}
