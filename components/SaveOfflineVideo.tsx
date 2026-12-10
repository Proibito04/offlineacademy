'use client'

import { useEffect, useRef, useState } from 'react'
import { Check, Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { downloadSize, hasDownload, onDownloadsChanged, saveDownload, type OfflineLesson, type OfflineTrack } from '@/lib/offline-downloads'
import type { VideoPlayerType } from '@/lib/video-player-settings'

export function SaveOfflineVideo({ lesson, src, tracks, playerType }: {
  lesson: OfflineLesson
  src: string
  tracks: OfflineTrack[]
  playerType: VideoPlayerType
}) {
  const [saved, setSaved] = useState<boolean | null>(null)
  const [progress, setProgress] = useState<string | null>(null)
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)

  useEffect(() => {
    let mounted = true
    if (!window.isSecureContext || !navigator.serviceWorker || !window.indexedDB) {
      setError(window.isSecureContext ? 'This browser does not support offline downloads.' : 'Open the app over HTTPS or localhost to save videos offline.')
      return
    }
    function refresh() {
      hasDownload(lesson.id).then(count => { if (mounted) setSaved(count > 0) })
        .catch(() => { if (mounted) setError('Could not access downloads on this device.') })
    }
    refresh()
    const unsubscribe = onDownloadsChanged(refresh)
    return () => {
      mounted = false
      unsubscribe()
      active.current?.abort()
      active.current = null
    }
  }, [lesson.id])

  async function save() {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setError('')
    setProgress('Preparing download…')
    // Persistence is best effort and some browsers need a user gesture.
    void navigator.storage?.persist?.().catch(() => {})
    try {
      await saveDownload(lesson, src, tracks, playerType, controller.signal, (bytes, total) => {
        setProgress(total ? `Downloading ${Math.floor(bytes / total * 100)}%` : `Downloading ${downloadSize(bytes)}`)
      })
      if (active.current === controller) setSaved(true)
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error && cause.name === 'QuotaExceededError'
        ? 'Device storage is full. Remove a download and try again.'
        : cause instanceof Error ? cause.message : 'Could not save the video. Try again.')
    } finally {
      if (active.current === controller) {
        active.current = null
        setProgress(null)
      }
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3 border-t bg-card px-4 py-3 text-sm lg:px-6">
      {progress ? <>
        <span role="status">{progress} · Keep this lesson open.</span>
        <Button variant="outline" size="sm" onClick={() => active.current?.abort()}>Cancel</Button>
      </> : saved ? (
        <span role="status" className="flex items-center gap-2"><Check className="h-4 w-4 text-primary" />Ready offline</span>
      ) : (
        <Button variant="outline" size="sm" onClick={save} disabled={saved === null}><Download className="h-4 w-4" />Save for offline</Button>
      )}
      <a href="/downloads" className="underline underline-offset-4">Downloads</a>
      {error && <span role="alert" className="text-destructive">{error}</span>}
    </div>
  )
}
