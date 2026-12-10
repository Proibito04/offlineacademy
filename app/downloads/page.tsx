'use client'

import { useEffect, useState } from 'react'
import { ArrowLeft, Download, Play, Trash2 } from 'lucide-react'
import { VideoPlayer } from '@/components/VideoPlayer'
import { Button } from '@/components/ui/button'
import { deleteDownload, downloadSize, listDownloads, onDownloadsChanged, readVideo, type OfflineTrack, type SavedLesson } from '@/lib/offline-downloads'

function DownloadedPlayer({ lesson }: { lesson: SavedLesson }) {
  const [media, setMedia] = useState<{ src: string; tracks: OfflineTrack[] } | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    const urls: string[] = []
    function localUrl(file: Blob) {
      const url = URL.createObjectURL(file)
      urls.push(url)
      return url
    }
    readVideo(lesson.id).then(saved => {
      if (!active) return
      if (!saved) throw new Error('This video is no longer saved on this device.')
      const tracks = saved.subtitles.map(({ file, ...track }) => ({ ...track, src: localUrl(file) }))
      setMedia({ src: localUrl(saved.video), tracks })
    }).catch(cause => { if (active) setError(cause instanceof Error ? cause.message : 'Could not open this download.') })
    return () => {
      active = false
      urls.forEach(url => URL.revokeObjectURL(url))
    }
  }, [lesson.id])
  return (
    <section aria-label="Downloaded lesson" className="space-y-3">
      <h2 className="text-xl font-semibold">{lesson.title}</h2>
      {error ? <p role="alert">{error}</p> : media ? (
        <VideoPlayer src={media.src} subtitles={media.tracks} playerType={lesson.playerType} />
      ) : <p role="status">Opening video…</p>}
    </section>
  )
}

export default function DownloadsPage() {
  const [lessons, setLessons] = useState<SavedLesson[] | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    setSelectedId(new URL(window.location.href).searchParams.get('lesson'))
    let active = true
    async function refresh() {
      try {
        const saved = await listDownloads()
        if (active) setLessons(saved.sort((a, b) => b.savedAt - a.savedAt))
      } catch {
        if (active) setError('Could not open device storage. Check your browser’s site storage settings.')
      }
    }
    void refresh()
    const unsubscribe = onDownloadsChanged(refresh)
    return () => { active = false; unsubscribe() }
  }, [])

  async function remove(lesson: SavedLesson) {
    if (!window.confirm(`Delete the downloaded copy of “${lesson.title}” from this device?`)) return
    try {
      await deleteDownload(lesson.id)
      if (selectedId === lesson.id) {
        window.history.replaceState(null, '', '/downloads')
        setSelectedId(null)
      }
      setError('')
      setNotice(`Deleted “${lesson.title}” from this device.`)
    } catch { setError('Could not delete this download. Try again.') }
  }
  const selected = lessons?.find(lesson => lesson.id === selectedId)
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b px-4 py-3">
        <div className="container mx-auto flex items-center gap-4">
          <a href="/" className="font-semibold">OfflineAcademy</a>
          <Button asChild variant="ghost" size="sm"><a href="/"><ArrowLeft className="h-4 w-4" />Library</a></Button>
        </div>
      </header>
      <main className="mx-auto max-w-3xl space-y-6 px-4 py-8">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Downloads</h1>
          {lessons && lessons.length > 0 && <p className="mt-1 text-sm text-muted-foreground">
            {lessons.length} {lessons.length === 1 ? 'video' : 'videos'} · {downloadSize(lessons.reduce((sum, lesson) => sum + lesson.bytes, 0))} on this device
          </p>}
        </div>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {selected && <DownloadedPlayer key={selected.id + selected.savedAt} lesson={selected} />}
        {selectedId && lessons && !selected && <p role="status">This lesson is not saved on this device.</p>}
        {lessons === null ? !error && <p role="status">Loading downloads…</p> : lessons.length === 0 ? (
          <div className="rounded-lg border bg-card p-6">
            <Download aria-hidden="true" className="mb-3 h-5 w-5 text-muted-foreground" />
            <p className="font-medium">No downloaded videos</p>
            <p className="mt-1 text-sm text-muted-foreground">Choose “Save for offline” on a video lesson while connected.</p>
          </div>
        ) : (
          <ul className="divide-y rounded-lg border bg-card" aria-label="Saved videos">
            {lessons.map(lesson => <li key={lesson.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="min-w-0 flex-1 basis-48">
                <p className="break-words font-medium">{lesson.title}</p>
                <p className="text-sm text-muted-foreground">{lesson.course} · {downloadSize(lesson.bytes)}</p>
              </div>
              <div className="flex gap-2">
                <Button asChild variant="outline" size="sm">
                  <a href={'/downloads?lesson=' + encodeURIComponent(lesson.id)} aria-label={'Play ' + lesson.title}><Play className="h-4 w-4" />Play</a>
                </Button>
                <Button variant="ghost" size="sm" onClick={() => remove(lesson)} aria-label={'Delete ' + lesson.title}><Trash2 className="h-4 w-4" />Delete</Button>
              </div>
            </li>)}
          </ul>
        )}
      </main>
    </div>
  )
}
