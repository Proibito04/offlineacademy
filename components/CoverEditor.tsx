'use client'

import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, ImagePlus, Loader2, RotateCcw, Shuffle, Image, Upload, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { CourseCover } from '@/components/CourseCover'
import { LessonCover } from '@/components/LessonCover'
import { VideoFramePicker } from '@/components/VideoFramePicker'
import { courseFileUrl, lessonThumbnailUrl } from '@/lib/course-file-url'
import { useToast } from '@/hooks/use-toast'
import { getCourseDisplayName } from '@/lib/course-display'
import {
  COVER_PALETTES, COVER_STYLES, courseCoverApiPath, generateCourseCoverDataUrl,
  getDefaultCoverOptions, type CourseCoverOptions,
} from '@/lib/course-cover'
import { cn } from '@/lib/utils'

export type CoverLesson = { id: string; title: string; type: string; order?: number; filePath?: string | null; thumbnail?: string | null; duration?: number | null }

type CoverEditorProps = {
  course: { name: string; displayName?: string | null; slug: string; thumbnail?: string | null }
  lesson?: CoverLesson
  initialTime?: number
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved?: (thumbnail: string | null) => void | Promise<void>
}

export function CoverEditor({ course, lesson, initialTime, open, onOpenChange, onSaved }: CoverEditorProps) {
  const courseTitle = getCourseDisplayName(course)
  const title = lesson?.title || courseTitle
  const currentThumbnail = lesson ? lessonThumbnailUrl(lesson.thumbnail) : course.thumbnail
  const canCapture = Boolean(lesson?.type === 'VIDEO' && lesson.filePath)
  const { toast } = useToast()
  const inputRef = React.useRef<HTMLInputElement>(null)
  const returnFocusRef = React.useRef<HTMLElement | null>(null)
  const [mode, setMode] = React.useState<'upload' | 'generate' | 'frames'>('upload')
  const [options, setOptions] = React.useState<CourseCoverOptions>(() => getDefaultCoverOptions(title))
  const [coverTitle, setCoverTitle] = React.useState(title.slice(0, 200))
  const [file, setFile] = React.useState<File | null>(null)
  const [fileUrl, setFileUrl] = React.useState<string | null>(null)
  const [reset, setReset] = React.useState(false)
  const [dragging, setDragging] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!open) return
    setMode('upload')
    setFile(null)
    setFileUrl(null)
    setReset(false)
    setError(null)
    setDragging(false)
    setOptions(getDefaultCoverOptions(title))
    setCoverTitle(title.slice(0, 200))
  }, [open, title, course.slug])

  React.useEffect(() => {
    if (!file) { setFileUrl(null); return }
    const url = URL.createObjectURL(file)
    setFileUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  const generated = React.useMemo(
    () => generateCourseCoverDataUrl(coverTitle.trim() || title, options), [coverTitle, title, options]
  )
  const preview = reset ? (lesson ? course.thumbnail : null) : mode === 'generate' ? generated : fileUrl || currentThumbnail || (lesson ? course.thumbnail : null)

  const selectFrame = React.useCallback((image: File) => {
    setFile(image)
    setReset(false)
    setError(null)
  }, [])

  const chooseFile = (image?: File) => {
    if (!image || saving) return
    if (image.size > 10 * 1024 * 1024) { setError('Choose an image smaller than 10 MB.'); return }
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(image.type)
      && !(image.type === '' && /\.(jpe?g|png|webp|gif)$/i.test(image.name))) {
      setError('Use a JPG, PNG, WebP or GIF image.'); return
    }
    setFile(image)
    setReset(false)
    setError(null)
    setMode('upload')
  }

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const init: RequestInit = reset ? { method: 'DELETE' } : mode === 'generate' ? {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'generate', title: coverTitle.trim() || title.slice(0, 200), ...options }),
      } : { method: 'POST' }
      if (!reset && mode !== 'generate') {
        if (!file) throw new Error('Choose an image first.')
        const form = new FormData()
        form.append('image', file)
        init.body = form
      }
      const endpoint = lesson ? `/api/lesson/${encodeURIComponent(lesson.id)}/cover` : courseCoverApiPath(course.slug)
      const response = await fetch(endpoint, init)
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'Could not save the cover. Please try again.')
      onOpenChange(false)
      toast({ title: reset ? 'Cover reset' : lesson ? 'Lesson cover saved' : 'Course cover saved', description: title })
      await onSaved?.(result.thumbnail)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not save the cover. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={next => { if (!saving) onOpenChange(next) }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
        <Dialog.Content onOpenAutoFocus={() => { returnFocusRef.current = document.activeElement as HTMLElement | null }}
          onCloseAutoFocus={event => { event.preventDefault(); returnFocusRef.current?.focus() }}
          className="fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border bg-background p-5 shadow-2xl sm:p-6">
          <div className="mb-5 pr-7">
            <Dialog.Title className="flex items-center gap-2 text-xl font-semibold"><ImagePlus className="h-5 w-5 text-primary" />{lesson ? 'Lesson cover' : 'Course cover'}</Dialog.Title>
            <Dialog.Description className="mt-1 truncate text-sm text-muted-foreground">Give {title} a cover of its own.</Dialog.Description>
          </div>
          <Dialog.Close asChild>
            <Button type="button" variant="ghost" size="icon" disabled={saving} className="absolute right-3 top-3 h-8 w-8" aria-label="Close cover editor"><X className="h-4 w-4" /></Button>
          </Dialog.Close>

          <div className="mb-5 aspect-video overflow-hidden rounded-xl border border-border bg-muted" aria-label="Cover preview">
            {mode !== 'generate' && fileUrl && !reset ? (
              <img src={fileUrl} alt="Uploaded cover preview" width={1280} height={720} className="h-full w-full object-cover"
                onError={() => { setError('This image could not be read. Please choose another image.'); setFile(null) }} />
            ) : lesson ? <LessonCover lesson={reset ? { ...lesson, thumbnail: null } : lesson} course={course} /> : <CourseCover title={title} thumbnail={preview} />}
          </div>

          <div className={cn('mb-4 grid gap-1 rounded-lg bg-muted p-1', !lesson || canCapture ? 'grid-cols-2' : 'grid-cols-1')} role="group" aria-label="Cover source">
            <Button type="button" variant="ghost" disabled={saving} aria-pressed={mode === 'upload'} className={cn('gap-2 px-2 text-xs sm:px-4 sm:text-sm', mode === 'upload' && 'bg-background shadow-sm')}
              onClick={() => { setMode('upload'); setReset(false); setError(null) }}><Upload className="h-4 w-4" />Upload image</Button>
            {!lesson && <Button type="button" variant="ghost" disabled={saving} aria-pressed={mode === 'generate'} className={cn('gap-2 px-2 text-xs sm:px-4 sm:text-sm', mode === 'generate' && 'bg-background shadow-sm')}
              onClick={() => { setMode('generate'); setReset(false); setError(null) }}><Image className="h-4 w-4" />Generate cover</Button>}
            {canCapture && <Button type="button" variant="ghost" disabled={saving} aria-pressed={mode === 'frames'} className={cn('gap-2 px-2 text-xs sm:px-4 sm:text-sm', mode === 'frames' && 'bg-background shadow-sm')}
              onClick={() => { setMode('frames'); setFile(null); setReset(false); setError(null) }}><Image className="h-4 w-4" />From video</Button>}
          </div>

          <fieldset disabled={saving} className="min-w-0 space-y-4">
            <legend className="sr-only">{mode === 'upload' ? 'Upload a cover image' : 'Customize your illustration'}</legend>
            {mode === 'upload' ? (
              <div>
                <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="sr-only" tabIndex={-1} aria-label="Choose cover image"
                  onChange={event => { chooseFile(event.target.files?.[0]); event.target.value = '' }} />
                <button type="button" disabled={saving} onClick={() => inputRef.current?.click()}
                  onDragOver={event => { event.preventDefault(); setDragging(true) }} onDragLeave={() => setDragging(false)}
                  onDrop={event => { event.preventDefault(); setDragging(false); chooseFile(event.dataTransfer.files[0]) }}
                  className={cn('flex w-full flex-col items-center gap-2 rounded-xl border-2 border-dashed px-5 py-6 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', dragging ? 'border-primary bg-primary/10' : 'border-border hover:border-primary/60 hover:bg-muted/50')}>
                  <Upload className="h-6 w-6 text-primary" />
                  <span className="max-w-full truncate text-sm font-medium">{file ? file.name : 'Choose an image or drop it here'}</span>
                  <span className="text-xs text-muted-foreground">JPG, PNG, WebP or GIF · up to 10 MB</span>
                </button>
                <p className="mt-2 text-xs text-muted-foreground">Images are cropped to 16:9, just like the preview.</p>
              </div>
            ) : mode === 'frames' && lesson?.filePath ? (
              <VideoFramePicker src={courseFileUrl(lesson.filePath)} initialTime={initialTime} onSelect={selectFrame} />
            ) : (
              <>
                <div>
                  <label htmlFor="cover-style" className="mb-2 block text-sm font-medium">Illustration style</label>
                  <select id="cover-style" value={options.style} onChange={event => setOptions(current => ({ ...current, style: event.target.value as CourseCoverOptions['style'] }))}
                    className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    {COVER_STYLES.map(style => <option key={style.value} value={style.value}>{style.label}</option>)}
                  </select>
                </div>
                <fieldset>
                  <legend className="mb-2 text-sm font-medium">Color palette</legend>
                  <div className="flex flex-wrap gap-2">
                    {COVER_PALETTES.map(palette => (
                      <button key={palette.value} type="button" title={palette.label} aria-label={`${palette.label} palette`} aria-pressed={options.palette === palette.value}
                        onClick={() => setOptions(current => ({ ...current, palette: palette.value }))}
                        className={cn('flex h-10 w-10 items-center justify-center rounded-full border-2 border-transparent text-white ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', options.palette === palette.value && 'ring-2 ring-primary ring-offset-2')}
                        style={{ background: `linear-gradient(135deg, ${palette.background}, ${palette.mid}, ${palette.accent})` }}>
                        {options.palette === palette.value && <Check className="h-4 w-4" />}
                      </button>
                    ))}
                  </div>
                </fieldset>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={options.showTitle} className="h-4 w-4 accent-primary"
                  onChange={event => setOptions(current => ({ ...current, showTitle: event.target.checked }))} />Show course title</label>
                {options.showTitle && <div><label htmlFor="cover-title" className="sr-only">Cover title</label><Input id="cover-title" value={coverTitle} maxLength={200} placeholder={title} onChange={event => setCoverTitle(event.target.value)} /></div>}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-muted-foreground">Made on your server. No internet or API key needed.</p>
                  <Button type="button" variant="outline" size="sm" className="gap-2" onClick={() => setOptions(current => ({ ...current, seed: crypto.getRandomValues(new Uint32Array(1))[0] % 2147483647 }))}><Shuffle className="h-3.5 w-3.5" />Shuffle</Button>
                </div>
              </>
            )}
          </fieldset>

          {reset && <p className="mt-4 text-sm text-muted-foreground" role="status">Save to {lesson ? 'restore the course cover with this lesson’s number and symbol' : 'restore the automatic course cover'}.</p>}
          {error && <p className="mt-4 text-sm text-destructive" role="alert">{error}</p>}
          <div className="sticky bottom-0 z-10 -mx-5 -mb-5 mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-background px-5 pb-5 pt-4 sm:-mx-6 sm:-mb-6 sm:px-6 sm:pb-6">
            {currentThumbnail ? <Button type="button" variant="ghost" size="sm" disabled={saving || reset} className="gap-1.5 text-muted-foreground" onClick={() => { setReset(true); setError(null) }}><RotateCcw className="h-3.5 w-3.5" />Reset cover</Button> : <span />}
            <div className="ml-auto flex gap-2">
              <Dialog.Close asChild><Button type="button" variant="outline" disabled={saving}>Cancel</Button></Dialog.Close>
              <Button type="button" disabled={saving || (!reset && mode !== 'generate' && !file)} className="gap-2" onClick={save}>
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}{saving ? 'Saving…' : 'Save cover'}
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
