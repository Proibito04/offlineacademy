'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, Wand2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { AudioEnhancementView } from '@/lib/audio-enhancement-types'

export function useLessonAudioEnhancement(lessonId?: string) {
  const [result, setResult] = useState<{ lessonId: string; value: AudioEnhancementView } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(Boolean(lessonId))
  const [submitting, setSubmitting] = useState(false)
  const [revision, setRevision] = useState(0)
  const activeLesson = useRef(lessonId)
  activeLesson.current = lessonId
  const pending = useRef<string | null>(null)
  const refresh = useCallback(() => setRevision(value => value + 1), [])

  useEffect(() => {
    setSubmitting(false)
    setError(null)
    if (!lessonId) { setLoading(false); return }
    const id = lessonId
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    setLoading(true)
    async function load() {
      try {
        const response = await fetch(`/api/lesson/${encodeURIComponent(id)}/enhanced-audio`, { cache: 'no-store', signal: controller.signal })
        const value = await response.json()
        if (!response.ok) throw new Error(value.error || 'Impossibile caricare lo stato dell’audio. Riprova.')
        if (controller.signal.aborted) return
        if (pending.current !== id) { setResult({ lessonId: id, value }); setError(null) }
        timer = setTimeout(load, ['queued', 'processing'].includes(value.status) || pending.current === id ? 2000 : 15000)
      } catch (cause) {
        if (controller.signal.aborted) return
        setError(cause instanceof Error ? cause.message : 'Impossibile contattare il server. Riprova.')
        timer = setTimeout(load, 5000)
      } finally { if (!controller.signal.aborted) setLoading(false) }
    }
    const visible = () => { if (document.visibilityState === 'visible') { clearTimeout(timer); void load() } }
    void load()
    document.addEventListener('visibilitychange', visible)
    return () => { controller.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', visible) }
  }, [lessonId, revision])

  const generate = useCallback(async () => {
    if (!lessonId || pending.current === lessonId) return
    pending.current = lessonId
    setSubmitting(true)
    setError(null)
    try {
      const response = await fetch(`/api/lesson/${encodeURIComponent(lessonId)}/enhanced-audio`, { method: 'POST' })
      const value = await response.json()
      if (!response.ok) throw new Error(value.error || 'Impossibile avviare il miglioramento audio. Riprova.')
      if (activeLesson.current === lessonId) { setResult({ lessonId, value }); refresh() }
    } catch (cause) {
      if (activeLesson.current === lessonId) setError(cause instanceof Error ? cause.message : 'Impossibile contattare il server. Riprova.')
    } finally {
      if (pending.current === lessonId) pending.current = null
      if (activeLesson.current === lessonId) setSubmitting(false)
    }
  }, [lessonId, refresh])
  return { view: result && result.lessonId === lessonId ? result.value : null, error, loading, submitting, generate, refresh }
}

export function LessonAudioEnhancement({ state, selected, onSelect }: {
  state: ReturnType<typeof useLessonAudioEnhancement>
  selected: boolean
  onSelect: (enhanced: boolean) => void
}) {
  const { view, error, loading, submitting, generate, refresh } = state
  const busy = submitting || view?.status === 'queued' || view?.status === 'processing'
  return (
    <div className="space-y-2 border-t bg-card px-4 py-3 lg:px-6" aria-label="Miglioramento audio">
      <div className="flex flex-wrap items-center gap-3">
        {view?.status === 'ready' && view.video ? (
          <label className="flex items-center gap-2 text-sm">
            <span>Traccia audio</span>
            <select aria-label="Traccia audio" value={selected ? 'enhanced' : 'original'} onChange={event => onSelect(event.target.value === 'enhanced')}
              className="rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
              <option value="original">Audio originale</option>
              <option value="enhanced">Audio migliorato</option>
            </select>
          </label>
        ) : (
          <Button type="button" variant="outline" size="sm" disabled={busy || loading} onClick={() => void generate()}>
            {busy || loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Wand2 className="h-4 w-4" aria-hidden="true" />}
            {busy ? 'Elaborazione…' : view?.status === 'failed' ? 'Riprova miglioramento audio' : 'Migliora audio'}
          </Button>
        )}
        {busy && <p role="status" className="text-sm text-muted-foreground">Puoi continuare a guardare il video o lasciare la pagina.</p>}
        {view?.originalAudioUrl && <a href={view.originalAudioUrl} className="text-sm text-muted-foreground underline underline-offset-4">Scarica audio originale</a>}
      </div>
      {view?.stale && <p className="text-sm text-muted-foreground">La traccia va aggiornata. Generala di nuovo per questa lezione.</p>}
      {(error || view?.error) && <p role="alert" className="text-sm text-destructive">{error || view?.error}</p>}
      {error && !view && <Button type="button" variant="ghost" size="sm" onClick={refresh}>Ricarica stato</Button>}
    </div>
  )
}
