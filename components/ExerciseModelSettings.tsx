'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import type { ExerciseModelCatalog } from '@/lib/exercise-ai'
import { loadExerciseModelCatalog } from '@/lib/exercise-model-client'
import { ExerciseModelSelect } from '@/components/ExerciseModelSelect'

export function ExerciseModelSettings({ clientId, saved }: { clientId: string; saved: string | null }) {
  const [catalog, setCatalog] = useState<ExerciseModelCatalog | null>(null)
  const [choice, setChoice] = useState(saved)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    loadExerciseModelCatalog(controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (result.clientId !== clientId) throw new Error('The active ChatGPT account changed. Reload Settings.')
      setCatalog(result)
      setChoice(result.selected)
    }).catch(e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not load exercise models.') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [clientId, reload, saved])

  async function save() {
    setSaving(true); setError(''); setMessage('')
    try {
      const response = await fetch('/api/chatgpt/models', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, model: choice }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data?.error || 'Could not save your exercise model.')
      setCatalog(data); setChoice(data.selected); setMessage('Exercise model saved.')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save your exercise model.') }
    finally { setSaving(false) }
  }
  const automatic = catalog?.models.find(m => m.slug === catalog.defaultModel)
  const unavailable = catalog?.selected && !catalog.models.some(m => m.slug === catalog.selected && m.compatible)
  return <div className="space-y-2 border-t pt-4">
    <Label htmlFor="chatgpt-model">Default exercise model</Label>
    {catalog ? <>
      <ExerciseModelSelect id="chatgpt-model" catalog={catalog} value={choice} onChange={slug => { setChoice(slug); setError(''); setMessage('') }}
        defaultLabel={automatic ? 'Automatic · ' + automatic.name : 'Automatic'} disabled={saving || loading} />
      <p className="text-xs text-muted-foreground">Used for written corrections and worksheet generation. You can choose a different generation model when adding a worksheet.</p>
      {unavailable && <p className="text-sm text-destructive">Your saved model is unavailable for this account. Choose another exercise model.</p>}
      {!automatic && <p className="text-sm">No worksheet-compatible model is available for this account.</p>}
      <Button type="button" size="sm" variant="outline" onClick={save} disabled={loading || saving || choice === catalog.selected}>{saving ? 'Saving…' : 'Save model'}</Button>
    </> : <p className="text-sm text-muted-foreground">{loading ? 'Loading available models…' : 'Current selection · ' + (saved || 'Automatic')}</p>}
    {error && <div role="alert" className="space-y-1 text-sm text-destructive"><p>{error}</p><button type="button" className="underline" disabled={loading || saving} onClick={() => setReload(n => n + 1)}>Reload model list</button></div>}
    {message && <p role="status" className="text-sm">{message}</p>}
  </div>
}
