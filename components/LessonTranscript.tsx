'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, FileText, Loader2, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatTimestampedTranscript, type TranscriptSegment } from '@/lib/transcript-format'

export interface LessonTranscriptView {
  status: 'not_generated' | 'queued' | 'processing' | 'failed' | 'ready' | 'no_speech' | 'needs_language'
  text: string
  segments: TranscriptSegment[]
  language: string | null
  generatedAt: string | null
  stale: boolean
  error: string | null
  subtitleUrl: string | null
}

export function useLessonTranscript(lessonId: string, enabled: boolean) {
  const [result, setResult] = useState<{ lessonId: string; value: LessonTranscriptView } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(enabled)
  const [retrying, setRetrying] = useState(false)
  const [revision, setRevision] = useState(0)
  const activeLesson = useRef(lessonId)
  activeLesson.current = lessonId
  const refresh = useCallback(() => setRevision(value => value + 1), [])

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    setLoading(true)
    setError(null)

    async function load() {
      try {
        const response = await fetch(`/api/lesson/${encodeURIComponent(lessonId)}/transcript`, {
          cache: 'no-store', signal: controller.signal,
        })
        const data = await response.json()
        if (!response.ok) throw new Error(data.error || 'Could not load the transcript.')
        if (controller.signal.aborted) return
        setResult({ lessonId, value: data })
        setError(null)
        if (data.status === 'queued' || data.status === 'processing') {
          timer = setTimeout(load, 5000)
        } else if (data.status === 'not_generated') {
          // A laptop bundle may be imported while this lesson is open.
          timer = setTimeout(load, 15000)
        }
      } catch (cause) {
        if (controller.signal.aborted) return
        setError(cause instanceof Error ? cause.message : 'Could not load the transcript.')
        timer = setTimeout(load, 15000)
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }

    void load()
    return () => { controller.abort(); if (timer) clearTimeout(timer) }
  }, [lessonId, enabled, revision])

  useEffect(() => {
    window.addEventListener('offlineacademy:transcription-language-changed', refresh)
    return () => window.removeEventListener('offlineacademy:transcription-language-changed', refresh)
  }, [refresh])

  const retry = useCallback(async () => {
    setRetrying(true)
    setError(null)
    try {
      const response = await fetch(`/api/lesson/${encodeURIComponent(lessonId)}/transcript/retry`, { method: 'POST' })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Could not queue transcription.')
      if (activeLesson.current === lessonId) refresh()
    } catch (cause) {
      if (activeLesson.current === lessonId) setError(cause instanceof Error ? cause.message : 'Could not queue transcription.')
    } finally {
      if (activeLesson.current === lessonId) setRetrying(false)
    }
  }, [lessonId, refresh])

  useEffect(() => { setRetrying(false) }, [lessonId])

  return { transcript: result?.lessonId === lessonId ? result.value : null, loading, error, retrying, retry, refresh }
}

export function LessonTranscript({ transcript, loading, error, retrying, retry, refresh }: ReturnType<typeof useLessonTranscript>) {
  const [copied, setCopied] = useState<'plain' | 'timestamps' | null>(null)
  const [fallback, setFallback] = useState<string | null>(null)
  const fallbackRef = useRef<HTMLTextAreaElement>(null)
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>()
  const busy = transcript?.status === 'queued' || transcript?.status === 'processing'
  const hasText = Boolean(transcript?.text)

  useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current) }, [])
  useEffect(() => {
    setCopied(null)
    setFallback(null)
  }, [transcript?.text])
  useEffect(() => {
    if (fallback !== null) { fallbackRef.current?.focus(); fallbackRef.current?.select() }
  }, [fallback])

  async function copy(mode: 'plain' | 'timestamps') {
    if (!transcript?.text) return
    const text = mode === 'plain' ? transcript.text : formatTimestampedTranscript(transcript.segments)
    let succeeded = false
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        succeeded = true
      }
    } catch { /* HTTP installations can require the selection-based fallback. */ }

    if (!succeeded) {
      const previousFocus = document.activeElement as HTMLElement | null
      const selection = document.createElement('textarea')
      selection.value = text
      selection.readOnly = true
      selection.style.position = 'fixed'
      selection.style.left = '-10000px'
      selection.setAttribute('aria-hidden', 'true')
      document.body.appendChild(selection)
      selection.select()
      try { succeeded = document.execCommand('copy') } catch { succeeded = false }
      selection.remove()
      if (succeeded) previousFocus?.focus({ preventScroll: true })
    }

    if (succeeded) {
      setFallback(null)
      setCopied(mode)
      if (copiedTimer.current) clearTimeout(copiedTimer.current)
      copiedTimer.current = setTimeout(() => setCopied(null), 2500)
    } else {
      setCopied(null)
      setFallback(text)
    }
  }

  return (
    <section aria-labelledby="lesson-transcript-heading" className="border-t bg-card px-4 py-6 lg:px-6">
      <div className="mx-auto max-w-6xl space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="lesson-transcript-heading" className="flex items-center gap-2 text-lg font-semibold">
              <FileText className="h-5 w-5" aria-hidden="true" /> Transcript
            </h2>
            {hasText && <p className="mt-1 text-xs text-muted-foreground">Automatically transcribed{transcript?.stale ? ' · Previous version' : ''}</p>}
          </div>
          {hasText && (
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => void copy('plain')}>
                {copied === 'plain' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copied === 'plain' ? 'Copied' : 'Copy text'}
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => void copy('timestamps')} disabled={!transcript?.segments.length}>
                {copied === 'timestamps' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copied === 'timestamps' ? 'Copied' : 'Copy with timestamps'}
              </Button>
            </div>
          )}
        </div>

        {loading && !transcript && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading transcript…</p>}
        {busy && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{transcript?.status === 'queued' ? 'Transcription queued. You can keep watching.' : 'Transcribing this lesson. You can keep watching.'}</p>}
        {transcript?.stale && hasText && <p className="text-sm text-muted-foreground">This transcript belongs to an earlier source or language setting. Updated subtitles will appear when regeneration finishes.</p>}
        {transcript?.status === 'not_generated' && <p className="text-sm text-muted-foreground">{hasText ? 'An updated transcript is not available yet. Import one from your laptop or regenerate it here.' : 'No transcript has been saved yet. Import one from your laptop or generate it here.'}</p>}
        {transcript?.status === 'no_speech' && <p className="text-sm text-muted-foreground">No speech was found in this lesson.</p>}
        {transcript?.status === 'needs_language' && <p role="alert" className="text-sm">Choose English, French, or Italian under <strong>Course actions → Transcript language</strong>, then retry transcription.</p>}
        {(error || transcript?.status === 'failed') && <p role="alert" className="text-sm text-destructive">{error || transcript?.error || 'Transcription failed. You can retry it.'}</p>}

        {hasText && <div className="whitespace-pre-wrap break-words text-sm leading-7" aria-label="Full lesson transcript">{transcript?.text}</div>}

        {fallback !== null && (
          <div className="space-y-2">
            <label htmlFor="transcript-copy-fallback" className="block text-sm">Automatic copying is unavailable. Copy the selected text using your keyboard or browser.</label>
            <textarea id="transcript-copy-fallback" ref={fallbackRef} readOnly value={fallback} className="min-h-40 w-full rounded-md border bg-background p-3 text-sm" />
          </div>
        )}
        <span role="status" className="sr-only">{copied ? 'Transcript copied to clipboard.' : ''}</span>
        {!busy && !loading && (transcript?.status === 'failed' || transcript?.status === 'needs_language' || transcript?.status === 'not_generated') && (
          <Button type="button" variant="outline" size="sm" onClick={() => void retry()} disabled={retrying}>
            {retrying ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
            {transcript.status === 'not_generated' ? 'Generate transcript' : 'Retry transcription'}
          </Button>
        )}
        {error && !transcript && <Button type="button" variant="outline" size="sm" onClick={refresh}>Retry loading</Button>}
      </div>
    </section>
  )
}
