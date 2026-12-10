'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Link2, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { MaterialFileRow, MaterialFileUpload } from '@/components/MaterialFileRow'
import { fileApi, uploadFile } from '@/lib/course-file-client'
import { canPreviewCourseFile, courseFileEndpoint, courseFileLessonEndpoint, type CourseFileEntry } from '@/lib/course-file-types'

type Module = { id: string; name: string; lessons: { id: string; title: string }[] }

export function CourseFilesClient({ courseSlug, courseTitle, modules, initialFiles }: {
  courseSlug: string
  courseTitle: string
  modules: Module[]
  initialFiles: CourseFileEntry[]
}) {
  const [files, setFiles] = useState(initialFiles)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [error, setError] = useState('')
  const [linkError, setLinkError] = useState('')
  const [message, setMessage] = useState('')
  const editing = files.find(file => file.id === editingId)
  const lessons = new Map(modules.flatMap(module => module.lessons.map(lesson => [lesson.id, lesson] as const)))
  const busy = uploading || updating

  async function addFile(selected: File) {
    setUploading(true)
    setError('')
    setMessage('')
    try {
      const { file } = await uploadFile(courseSlug, selected)
      setFiles(previous => [file, ...previous.filter(item => item.id !== file.id)])
      setMessage(`${file.title} is in Course Files.`)
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setUploading(false)
    }
  }

  async function removeFile(file: CourseFileEntry) {
    if (!window.confirm(`Delete “${file.title}” from this course? This also removes all its lesson links.`)) return
    setUpdating(true)
    setError('')
    setMessage('')
    try {
      await fileApi(courseFileEndpoint(courseSlug, file.id), { method: 'DELETE' })
      setFiles(previous => previous.filter(item => item.id !== file.id))
      setMessage('File deleted.')
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setUpdating(false)
    }
  }

  async function toggleLesson(fileId: string, lessonId: string, linked: boolean) {
    setUpdating(true)
    setLinkError('')
    try {
      await fileApi(courseFileLessonEndpoint(courseSlug, fileId, lessonId), { method: linked ? 'PUT' : 'DELETE' })
      setFiles(previous => previous.map(file => file.id === fileId ? {
        ...file,
        links: linked ? [...file.links, { lessonId }] : file.links.filter(link => link.lessonId !== lessonId),
      } : file))
    } catch (error) {
      setLinkError((error as Error).message)
    } finally {
      setUpdating(false)
    }
  }

  return (
    <main className="mx-auto max-w-4xl space-y-6 px-4 py-8 sm:px-6 sm:py-12">
      <Link href={`/course/${encodeURIComponent(courseSlug)}`} className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" />{courseTitle}
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold">Course Files</h2>
          <p className="mt-1 text-sm text-muted-foreground">PDFs, Word documents, PowerPoint slides, text files, and images up to 20 MB.</p>
        </div>
        <MaterialFileUpload uploading={uploading} disabled={updating} onSelect={addFile} />
      </div>
      {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {files.length ? (
        <ul className="space-y-2">
          {files.map(file => (
            <MaterialFileRow
              key={file.id} {...file} url={courseFileEndpoint(courseSlug, file.id)} preview={canPreviewCourseFile(file.mimeType)}
              details={file.links.length ? (
                <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground" aria-label="Linked lessons">
                  {file.links.map(({ lessonId }) => lessons.has(lessonId) && (
                    <li key={lessonId}>
                      <Link href={`/watch/${encodeURIComponent(lessonId)}?course=${encodeURIComponent(courseSlug)}`} className="underline hover:text-foreground">
                        {lessons.get(lessonId)?.title}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-1.5 text-xs text-muted-foreground">No linked lessons</p>}
            >
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { setLinkError(''); setEditingId(file.id) }} aria-label={`Manage lesson links for ${file.title}`}>
                <Link2 className="h-4 w-4" /><span className="hidden sm:inline">Lesson links</span>
              </Button>
              <Button type="button" variant="ghost" size="icon" className="h-8 w-8 hover:text-destructive" disabled={busy} onClick={() => removeFile(file)} aria-label={`Delete ${file.title}`} title="Delete from course">
                <Trash2 className="h-4 w-4" />
              </Button>
            </MaterialFileRow>
          ))}
        </ul>
      ) : <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">No files in this course yet.</p>}

      <Dialog open={Boolean(editing)} onOpenChange={open => { if (!open && !updating) setEditingId(null) }}>
        {editing && (
          <DialogContent closeDisabled={updating}>
            <DialogTitle>Lesson links</DialogTitle>
            <DialogDescription className="break-words">{editing.title}</DialogDescription>
            {linkError && <p role="alert" className="mt-3 text-sm text-destructive">{linkError}</p>}
            <div className="mt-4 max-h-[50dvh] space-y-4 overflow-y-auto">
              {lessons.size === 0 && <p className="text-sm text-muted-foreground">Add a lesson to this course to link this file.</p>}
              {modules.filter(module => module.lessons.length > 0).map(module => (
                <fieldset key={module.id} className="space-y-2">
                  <legend className="mb-1 text-sm font-medium">{module.name}</legend>
                  {module.lessons.map(lesson => (
                    <label key={lesson.id} className="flex items-start gap-2 rounded-md p-1.5 text-sm hover:bg-muted">
                      <input
                        type="checkbox"
                        checked={editing.links.some(link => link.lessonId === lesson.id)}
                        disabled={updating}
                        onChange={event => toggleLesson(editing.id, lesson.id, event.target.checked)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                      />
                      {lesson.title}
                    </label>
                  ))}
                </fieldset>
              ))}
            </div>
          </DialogContent>
        )}
      </Dialog>
    </main>
  )
}
