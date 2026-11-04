'use client'

import * as React from 'react'
import { Camera, Check, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { captureVideoFrame, loadFrameVideo } from '@/lib/video-frame-capture'
import { cn, formatTime } from '@/lib/utils'

export function VideoFramePicker({ src, initialTime, onSelect }: {
  src: string
  initialTime?: number
  onSelect: (file: File) => void
}) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null)
  const abortRef = React.useRef<AbortController | null>(null)
  const [frames, setFrames] = React.useState<Array<{ time: number; url: string; file: File }>>([])
  const [duration, setDuration] = React.useState(0)
  const [time, setTime] = React.useState(initialTime || 0)
  const [selected, setSelected] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const [attempt, setAttempt] = React.useState(0)

  React.useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const video = document.createElement('video')
    const urls: string[] = []
    videoRef.current = video
    abortRef.current = controller
    setFrames([])
    setError(null)
    setBusy(true)
    const suggest = async () => {
      try {
        const length = await loadFrameVideo(video, src, signal)
        setDuration(length)
        setTime(Math.min(initialTime || length * 0.1, Math.max(0, length - 0.05)))
        // Sample across the lesson rather than taking five near-identical intro frames.
        const times = [0.1, 0.25, 0.5, 0.75, 0.9].map(fraction => length * fraction)
        for (const [index, timestamp] of Array.from(times.entries())) {
          const file = await captureVideoFrame(video, timestamp, signal)
          if (signal.aborted) return
          const url = URL.createObjectURL(file)
          urls.push(url)
          setFrames(current => [...current, { time: timestamp, url, file }])
          if (index === 0) { setSelected(file.name); onSelect(file) }
        }
      } catch (error) {
        if (!signal.aborted) setError(error instanceof Error ? error.message : 'Could not read frames from this video.')
      } finally {
        if (!signal.aborted) setBusy(false)
      }
    }
    void suggest()
    return () => {
      controller.abort()
      video.removeAttribute('src')
      video.load()
      urls.forEach(url => URL.revokeObjectURL(url))
      videoRef.current = null
    }
  }, [src, initialTime, onSelect, attempt])

  const capture = async () => {
    if (!videoRef.current || !abortRef.current || busy) return
    const { signal } = abortRef.current
    setBusy(true)
    setError(null)
    try {
      const file = await captureVideoFrame(videoRef.current, time, signal)
      if (!signal.aborted) { setSelected(file.name); onSelect(file) }
    } catch (error) {
      if (!signal.aborted) setError(error instanceof Error ? error.message : 'Could not capture this frame.')
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <p className="mb-2 text-sm font-medium">Choose a suggested frame</p>
        <div className="grid grid-cols-5 gap-2">
          {Array.from({ length: 5 }, (_, index) => {
            const frame = frames[index]
            return frame ? (
              <button key={frame.time} type="button" aria-label={`Use frame at ${formatTime(frame.time)}`} aria-pressed={selected === frame.file.name}
                onClick={() => { setSelected(frame.file.name); setTime(frame.time); onSelect(frame.file) }}
                className={cn('group relative aspect-video overflow-hidden rounded-md border-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', selected === frame.file.name ? 'border-primary' : 'border-transparent')}>
                <img src={frame.url} alt={`Video frame at ${formatTime(frame.time)}`} className="h-full w-full object-cover" />
                <span className="absolute bottom-0 inset-x-0 bg-black/70 py-0.5 text-[10px] text-white">{formatTime(frame.time)}</span>
                {selected === frame.file.name && <Check className="absolute right-0.5 top-0.5 h-3.5 w-3.5 rounded-full bg-primary text-primary-foreground" />}
              </button>
            ) : <div key={index} className={cn('aspect-video rounded-md bg-muted', busy && 'animate-pulse')} />
          })}
        </div>
        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
          {busy && <Loader2 className="h-3 w-3 animate-spin" />}
          {busy ? 'Reading video frames…' : 'Frames are taken locally from your video.'}
        </p>
      </div>
      {duration > 0 && <div className="space-y-2">
        <div className="flex justify-between gap-2 text-sm"><label htmlFor="frame-time">Or pick an exact moment</label><output htmlFor="frame-time" className="font-mono text-xs text-muted-foreground">{formatTime(time)} / {formatTime(duration)}</output></div>
        <input id="frame-time" type="range" min={0} max={Math.max(0, duration - 0.05)} step={0.1} value={time} disabled={busy}
          onChange={event => setTime(Number(event.target.value))} className="w-full accent-primary" />
        <Button type="button" variant="outline" size="sm" className="gap-2" onClick={capture} disabled={busy}><Camera className="h-4 w-4" />Capture frame at {formatTime(time)}</Button>
      </div>}
      {error && <div role="alert" className="space-y-2"><p className="text-sm text-destructive">{error}</p><Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setAttempt(value => value + 1)}>Try again</Button></div>}
    </div>
  )
}
