'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { Check, Loader2, PenLine, Save } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { LessonAttachments } from '@/components/LessonAttachments'

const MAX_NOTE_LENGTH = 50_000

async function readResponse<T>(response: Response, fallback: string): Promise<T> {
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new Error(data?.error || fallback)
  return data as T
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback
}

function LessonNote({ lessonId }: { lessonId: string }) {
  const inputId = useId()
  const [content, setContent] = useState('')
  const [savedContent, setSavedContent] = useState('')
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const mounted = useRef(true)
  const draftKey = `offlineacademy:lesson-note:${lessonId}`
  const changed = content !== savedContent

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    fetch(`/api/lesson/${encodeURIComponent(lessonId)}/notes`, { cache: 'no-store', signal: controller.signal })
      .then(response => readResponse<{ content: string }>(response, 'Could not load your note.'))
      .then(data => {
        if (controller.signal.aborted) return
        let draft: string | null = null
        try { draft = sessionStorage.getItem(draftKey) } catch { /* Draft storage is optional. */ }
        setContent(draft ?? data.content)
        setSavedContent(data.content)
        setSaved(Boolean(data.content))
        setLoaded(true)
      })
      .catch(error => {
        if (!controller.signal.aborted) setError(errorMessage(error, 'Could not load your note.'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [lessonId, draftKey, loadAttempt])

  // Keep an unsaved draft when navigating between lessons in this tab.
  useEffect(() => {
    if (!loaded) return
    try {
      if (changed) sessionStorage.setItem(draftKey, content)
      else sessionStorage.removeItem(draftKey)
    } catch { /* Saving to the server still works without browser storage. */ }
  }, [loaded, changed, draftKey, content])

  useEffect(() => {
    if (!changed) return
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warnBeforeUnload)
    return () => window.removeEventListener('beforeunload', warnBeforeUnload)
  }, [changed])

  async function saveNote() {
    if (!loaded || saving || !changed) return
    const snapshot = content
    setSaving(true)
    setError(null)
    try {
      const response = await fetch(`/api/lesson/${encodeURIComponent(lessonId)}/notes`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: snapshot }),
      })
      const data = await readResponse<{ content: string }>(response, 'Could not save your note. Please try again.')
      // Preserve any edits made while the save was in progress.
      if (mounted.current) {
        setSavedContent(data.content)
        setSaved(true)
      }
    } catch (error) {
      if (mounted.current) setError(errorMessage(error, 'Could not save your note. Please try again.'))
    } finally {
      if (mounted.current) setSaving(false)
    }
  }

  return (
    <Card>
      <CardHeader className="p-4 pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <PenLine className="h-4 w-4 text-primary" />
          <label htmlFor={inputId}>Lesson notes</label>
        </CardTitle>
        <CardDescription>Keep your own notes for this lesson.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 p-4 pt-0">
        <Textarea
          id={inputId}
          value={content}
          onChange={event => setContent(event.target.value)}
          placeholder={loading ? 'Loading your note...' : 'Write key ideas, questions, or things to review...'}
          disabled={!loaded || loading}
          maxLength={MAX_NOTE_LENGTH}
          className="min-h-[150px] resize-y"
          aria-describedby={`${inputId}-status`}
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span id={`${inputId}-status`} role="status" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            {loading ? 'Loading note...' : saving ? <><Loader2 className="h-3.5 w-3.5 animate-spin" />Saving...</> : changed ? 'Unsaved changes' : loaded && saved ? <><Check className="h-3.5 w-3.5" />Saved</> : 'Notes are saved to this lesson.'}
          </span>
          <Button type="button" size="sm" onClick={saveNote} disabled={!loaded || loading || saving || !changed}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {saving ? 'Saving...' : savedContent ? 'Save changes' : 'Save note'}
          </Button>
        </div>
        {content.length >= MAX_NOTE_LENGTH - 1000 && (
          <p className="text-xs text-muted-foreground">{content.length.toLocaleString()} / {MAX_NOTE_LENGTH.toLocaleString()} characters</p>
        )}
        {error && (
          <div role="alert" className="space-y-2 rounded-md border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive">
            <p>{error}</p>
            {!loaded && <Button type="button" variant="outline" size="sm" onClick={() => setLoadAttempt(attempt => attempt + 1)} disabled={loading}>Retry loading note</Button>}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

export function LessonNotebook({ lessonId, courseSlug }: { lessonId: string; courseSlug: string }) {
  return (
    <section aria-label="Lesson notes and attachments" className="border-t bg-card p-4 lg:p-6">
      <div className="mx-auto max-w-3xl space-y-4">
        <LessonNote key={`note-${lessonId}`} lessonId={lessonId} />
        <LessonAttachments key={`attachments-${lessonId}`} lessonId={lessonId} courseSlug={courseSlug} />
      </div>
    </section>
  )
}
