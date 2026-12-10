'use client'

import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { TranscriptionLanguage } from '@/lib/transcript-format'

export function CourseTranscriptionSettings({ courseSlug, open, onOpenChange, onSaved }: {
  courseSlug: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: (message: string) => void
}) {
  const [language, setLanguage] = useState<TranscriptionLanguage>('auto')
  const [loading, setLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setLoading(true)
    setLoaded(false)
    setError(null)
    fetch(`/api/courses/${encodeURIComponent(courseSlug)}/transcription`, { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const data = await response.json()
        if (!response.ok) throw new Error(data.error || 'Could not load the transcript language.')
        if (!controller.signal.aborted) { setLanguage(data.language); setLoaded(true) }
      })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load the transcript language.') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [open, courseSlug])

  async function save() {
    setSaving(true)
    setError(null)
    try {
      const response = await fetch(`/api/courses/${encodeURIComponent(courseSlug)}/transcription`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ language }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Could not save the transcript language.')
      window.dispatchEvent(new CustomEvent('offlineacademy:transcription-language-changed'))
      const unavailable = Array.isArray(data.unavailable) ? data.unavailable.length : 0
      onSaved(unavailable
        ? `Transcript language saved. ${data.queued || 0} transcription${data.queued === 1 ? '' : 's'} queued; ${unavailable} lesson${unavailable === 1 ? '' : 's'} could not be queued. Check the media files and retry those lessons.`
        : 'Transcript language saved')
      onOpenChange(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the transcript language.')
    } finally { setSaving(false) }
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!saving) onOpenChange(next) }}>
      <DialogContent className="max-w-md" closeDisabled={saving}>
        <DialogTitle>Transcript language</DialogTitle>
        <DialogDescription>Choose the language spoken in this course. Transcripts and subtitles keep the original language.</DialogDescription>
        <div className="my-5 space-y-2">
          <label htmlFor="course-transcription-language" className="block text-sm font-medium">Spoken language</label>
          <select id="course-transcription-language" value={language} onChange={event => setLanguage(event.target.value as TranscriptionLanguage)} disabled={loading || saving} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <option value="auto">Auto detect</option>
            <option value="en">English</option>
            <option value="fr">French</option>
            <option value="it">Italian</option>
          </select>
          <p className="text-xs text-muted-foreground">Changing the language regenerates existing saved transcripts. Lessons waiting for laptop import remain deferred.</p>
          {loading && <p role="status" className="text-sm text-muted-foreground">Loading settings…</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button type="button" onClick={() => void save()} disabled={!loaded || loading || saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
