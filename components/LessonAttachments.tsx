'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { FileText, Link2, Loader2, Trash2, Unlink } from 'lucide-react'
import { MaterialFileRow, MaterialFileUpload } from '@/components/MaterialFileRow'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { fileApi, uploadFile } from '@/lib/course-file-client'
import { canPreviewCourseFile, courseFileEndpoint, courseFileLessonEndpoint, courseFilesEndpoint, type CourseFileEntry, type CourseFileMetadata } from '@/lib/course-file-types'

type LessonPdf = Omit<CourseFileMetadata, 'mimeType'>
type Attachments = { items: LessonPdf[]; courseFiles?: CourseFileMetadata[] }

function CourseFilePicker({ courseSlug, attached, busy, onSelect }: {
  courseSlug: string
  attached: CourseFileMetadata[]
  busy: boolean
  onSelect: (file: CourseFileMetadata) => void
}) {
  const [files, setFiles] = useState<CourseFileEntry[] | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    fileApi<{ files: CourseFileEntry[] }>(courseFilesEndpoint(courseSlug), { signal: controller.signal }).then(
      data => setFiles(data.files),
      error => { if (!controller.signal.aborted) setError(error.message) },
    )
    return () => controller.abort()
  }, [courseSlug, attempt])

  if (error) return (
    <div className="mt-4 space-y-2">
      <p role="alert" className="text-sm text-destructive">{error}</p>
      <Button variant="outline" size="sm" onClick={() => setAttempt(value => value + 1)}>Retry</Button>
    </div>
  )

  if (!files) return <p role="status" className="mt-4 text-sm text-muted-foreground">Loading Course Files…</p>
  const available = files.filter(file => !attached.some(item => item.id === file.id))
  if (!available.length) return (
    <div className="mt-4 space-y-2 text-sm text-muted-foreground">
      <p>{files.length ? 'All course files are already attached to this lesson.' : 'This course has no uploaded files yet.'}</p>
      <Link href={`/course/${encodeURIComponent(courseSlug)}/files`} className="font-medium text-primary underline">Open Course Files</Link>
    </div>
  )

  return (
    <ul className="mt-4 max-h-[50dvh] space-y-2 overflow-y-auto">
      {available.map(file => (
        <li key={file.id} className="flex items-center justify-between gap-3 rounded-md border p-2.5">
          <span className="min-w-0 break-words text-sm">{file.title}</span>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => onSelect(file)} aria-label={`Attach ${file.title}`}>Attach</Button>
        </li>
      ))}
    </ul>
  )
}

export function LessonAttachments({ courseSlug, lessonId }: { courseSlug: string; lessonId: string }) {
  const endpoint = `/api/lesson/${encodeURIComponent(lessonId)}/attachments`
  const [data, setData] = useState<Attachments | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [uploading, setUploading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const courseFiles = data?.courseFiles ?? []
  const disabled = !data || busy || uploading

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    fileApi<Attachments>(endpoint, { signal: controller.signal }).then(
      setData,
      error => { if (!controller.signal.aborted) setError(error.message) },
    )
    return () => controller.abort()
  }, [endpoint, attempt])

  function showAttached(file: CourseFileMetadata) {
    setData(previous => previous && {
      ...previous,
      courseFiles: [file, ...(previous.courseFiles ?? []).filter(item => item.id !== file.id)],
    })
    setMessage(`${file.title} attached.`)
  }

  async function addFile(selected: File) {
    setUploading(true)
    setError('')
    setMessage('')
    try {
      const { file } = await uploadFile(courseSlug, selected, lessonId)
      showAttached(file)
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setUploading(false)
    }
  }

  async function attach(file: CourseFileMetadata) {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await fileApi(courseFileLessonEndpoint(courseSlug, file.id, lessonId), { method: 'PUT' })
      showAttached(file)
      setPickerOpen(false)
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function remove(file: LessonPdf, shared: boolean) {
    if (!shared && !window.confirm(`Delete “${file.title}” from this lesson?`)) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const url = shared ? courseFileLessonEndpoint(courseSlug, file.id, lessonId) : `${endpoint}/${encodeURIComponent(file.id)}`
      await fileApi(url, { method: 'DELETE' })
      setData(previous => previous && (shared ? {
        ...previous, courseFiles: (previous.courseFiles ?? []).filter(item => item.id !== file.id),
      } : {
        ...previous, items: previous.items.filter(item => item.id !== file.id),
      }))
      setMessage(shared ? 'File unlinked from this lesson.' : 'PDF deleted.')
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0 p-4 pb-3">
        <div className="space-y-1.5">
          <CardTitle className="flex items-center gap-2 text-base"><FileText className="h-4 w-4 text-primary" />Attachments</CardTitle>
          <CardDescription>Upload a file up to 20 MB or choose one from the course.</CardDescription>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => { setError(''); setPickerOpen(true) }}>
            <Link2 className="h-4 w-4" />Attach from Course Files
          </Button>
          <MaterialFileUpload uploading={uploading} disabled={disabled} onSelect={addFile} />
        </div>
      </CardHeader>
      <CardContent className="space-y-3 p-4 pt-0">
        {!data && !error && <p role="status" className="text-sm text-muted-foreground">Loading attachments…</p>}
        {data && (
          courseFiles.length || data.items.length ? (
            <ul className="space-y-2">
              {courseFiles.map(file => (
                <MaterialFileRow key={file.id} {...file} url={courseFileEndpoint(courseSlug, file.id)} preview={canPreviewCourseFile(file.mimeType)}>
                  <Button type="button" variant="ghost" size="icon" className="h-8 w-8" disabled={disabled} onClick={() => remove(file, true)} aria-label={`Unlink ${file.title}`} title="Unlink from lesson">
                    <Unlink className="h-4 w-4" />
                  </Button>
                </MaterialFileRow>
              ))}
              {data.items.map(file => (
                <MaterialFileRow key={file.id} {...file} url={`${endpoint}/${encodeURIComponent(file.id)}`} preview>
                  <Button type="button" variant="ghost" size="icon" className="h-8 w-8 hover:text-destructive" disabled={disabled} onClick={() => remove(file, false)} aria-label={`Delete ${file.title}`} title="Delete PDF">
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </MaterialFileRow>
              ))}
            </ul>
          ) : <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">No files attached yet.</p>
        )}
        {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
        {error && !pickerOpen && (
          <div className="space-y-2">
            <p role="alert" className="text-sm text-destructive">{error}</p>
            {!data && <Button variant="outline" size="sm" onClick={() => setAttempt(value => value + 1)}>Retry loading attachments</Button>}
          </div>
        )}
      </CardContent>
      <Dialog open={pickerOpen} onOpenChange={open => { if (!open && !busy) setPickerOpen(false) }}>
        <DialogContent closeDisabled={busy}>
          <DialogTitle>Attach from Course Files</DialogTitle>
          <DialogDescription>Choose a file to link to this lesson.</DialogDescription>
          {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
          {busy && <p role="status" className="mt-3 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Attaching…</p>}
          {pickerOpen && <CourseFilePicker courseSlug={courseSlug} attached={courseFiles} busy={busy} onSelect={attach} />}
        </DialogContent>
      </Dialog>
    </Card>
  )
}
