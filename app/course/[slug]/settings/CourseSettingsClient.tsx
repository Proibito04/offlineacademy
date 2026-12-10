'use client'

import * as React from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowDown, ArrowLeft, ArrowUp, ArrowUpDown, CheckCircle2, Film, ImagePlus, Link2, Loader2, PencilLine, Plus, Trash2, Upload } from 'lucide-react'
import { Header } from '@/components/Header'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import { CoverEditor } from '@/components/CoverEditor'
import { LessonCover } from '@/components/LessonCover'
import { getCourseDisplayName } from '@/lib/course-display'
import { groupCourseLessons, isLessonActivity } from '@/lib/course-lesson-groups'
import { uploadLessonVideo } from '@/lib/lesson-upload-client'

type Lesson = {
  id: string; title: string; type: string; order: number; moduleId: string
  parentLessonId: string | null
  fileName: string; filePath?: string; thumbnail: string | null; duration: number | null
}
type CourseModule = { id: string; name: string; order: number; lessons: Lesson[] }
type CourseData = {
  course: { id: string; slug: string; name: string; displayName: string | null; thumbnail: string | null }
  modules: CourseModule[]
}
type Editor = { mode: 'add' | 'edit' | 'move' | 'remove' | 'link'; lesson?: Lesson }
const END = '__end__'
const NEW_MODULE = '__new_module__'
const STANDALONE = '__standalone__'
const VIDEO_ACCEPT = '.mp4,.webm,.mkv,.mov,.avi,.m4v,.flv,.wmv'

async function responseData(response: Response) {
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || 'Could not save your changes. Please try again.')
  return data
}

export function CourseSettingsClient({ initialData }: { initialData: CourseData }) {
  const router = useRouter()
  const [data, setData] = React.useState(initialData)
  const [editor, setEditor] = React.useState<Editor | null>(null)
  const [title, setTitle] = React.useState('')
  const [moduleId, setModuleId] = React.useState('')
  const [beforeLessonId, setBeforeLessonId] = React.useState(END)
  const [parentLessonId, setParentLessonId] = React.useState(STANDALONE)
  const [video, setVideo] = React.useState<File | null>(null)
  const [thumbnail, setThumbnail] = React.useState<File | null>(null)
  const [thumbnailPreview, setThumbnailPreview] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [uploadProgress, setUploadProgress] = React.useState<number | null>(null)
  const uploadController = React.useRef<AbortController | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [notice, setNotice] = React.useState<{ text: string; error?: boolean } | null>(null)
  const [coverLesson, setCoverLesson] = React.useState<Lesson | null>(null)
  const { course, modules } = data
  const courseTitle = getCourseDisplayName(course)
  const endpoint = `/api/courses/${encodeURIComponent(course.slug)}/lessons`
  const lessonCount = modules.reduce((total, module) => total + module.lessons.length, 0)
  const groupedModules = React.useMemo(() => groupCourseLessons(modules), [modules])
  const parentModules = modules.map(module => ({
    ...module,
    lessons: module.lessons.filter(lesson => !isLessonActivity(lesson.type)),
  })).filter(module => module.lessons.length > 0)

  React.useEffect(() => {
    if (!thumbnail) { setThumbnailPreview(null); return }
    const url = URL.createObjectURL(thumbnail)
    setThumbnailPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [thumbnail])

  React.useEffect(() => () => uploadController.current?.abort(), [])

  React.useEffect(() => {
    if (!busy) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [busy])

  const reload = async () => {
    const nextData = await responseData(await fetch(endpoint, { cache: 'no-store' }))
    setData(nextData)
    window.dispatchEvent(new Event('courses-updated'))
    router.refresh()
  }

  const openEditor = (mode: Editor['mode'], lesson?: Lesson, targetModuleId?: string, beforeId = END) => {
    if (busy) return
    setEditor({ mode, lesson })
    setTitle(lesson?.title || '')
    setModuleId(targetModuleId || lesson?.moduleId || modules[0]?.id || NEW_MODULE)
    setParentLessonId(lesson?.parentLessonId || STANDALONE)
    if (mode === 'move' && lesson) {
      const groups = groupedModules.find(module => module.id === lesson.moduleId)?.lessonGroups || []
      setBeforeLessonId(groups[groups.findIndex(item => item.lesson.id === lesson.id) + 1]?.lesson.id || END)
    } else setBeforeLessonId(beforeId)
    setVideo(null)
    setThumbnail(null)
    setError(null)
    setNotice(null)
    setUploadProgress(null)
  }

  const refreshAfterSave = async (text: string, warning?: string) => {
    setEditor(null)
    setNotice({ text: warning || text, error: Boolean(warning) })
    try { await reload() }
    catch { setNotice({ text: `${warning || text} Reload this page to see the latest lesson list.`, error: true }) }
  }

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!editor || busy) return
    setError(null)
    if ((editor.mode === 'add' || editor.mode === 'edit') && !title.trim()) { setError('Enter a lesson title.'); return }
    if (editor.mode === 'add' && !video) { setError('Choose a video to upload.'); return }
    if (thumbnail && (thumbnail.size > 10 * 1024 * 1024 || !/\.(jpe?g|png|webp|gif)$/i.test(thumbnail.name))) {
      setError('Choose a JPG, PNG, WebP or GIF thumbnail under 10 MB.'); return
    }
    setBusy(true)
    try {
      let lesson = editor.lesson
      if (editor.mode === 'add' && video) {
        const params = new URLSearchParams({ title: title.trim(), fileName: video.name })
        if (moduleId !== NEW_MODULE) params.set('moduleId', moduleId)
        if (beforeLessonId !== END) params.set('beforeLessonId', beforeLessonId)
        setUploadProgress(0)
        uploadController.current = new AbortController()
        lesson = (await uploadLessonVideo<Lesson>(`${endpoint}?${params}`, video, setUploadProgress, uploadController.current.signal)).lesson
        setUploadProgress(100)
      } else if (editor.mode === 'remove' && lesson) {
        await responseData(await fetch(`${endpoint}/${encodeURIComponent(lesson.id)}`, { method: 'DELETE' }))
      } else if (lesson) {
        const body = editor.mode === 'move'
          ? { moduleId, beforeLessonId: beforeLessonId === END ? null : beforeLessonId }
          : editor.mode === 'link' ? { parentLessonId: parentLessonId === STANDALONE ? null : parentLessonId } : { title: title.trim() }
        await responseData(await fetch(`${endpoint}/${encodeURIComponent(lesson.id)}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        }))
      }
      let warning: string | undefined
      if (thumbnail && lesson && (editor.mode === 'add' || editor.mode === 'edit')) {
        try {
          const form = new FormData()
          form.append('image', thumbnail)
          await responseData(await fetch(`/api/lesson/${encodeURIComponent(lesson.id)}/cover`, { method: 'POST', body: form }))
        } catch (failure) {
          warning = `The lesson was saved, but its thumbnail could not be uploaded. ${failure instanceof Error ? failure.message : 'Use the thumbnail button to try again.'}`
        }
      }
      const messages = { add: 'Lesson added.', edit: 'Lesson updated.', move: 'Lesson moved.', remove: 'Lesson removed.', link: 'Lesson association updated.' }
      await refreshAfterSave(messages[editor.mode], warning)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save your changes.')
    } finally { uploadController.current = null; setBusy(false); setUploadProgress(null) }
  }

  const moveOne = async (lesson: Lesson, siblings: Lesson[], direction: -1 | 1) => {
    if (busy) return
    const index = siblings.findIndex(item => item.id === lesson.id)
    const beforeId = direction === -1 ? siblings[index - 1]?.id : siblings[index + 2]?.id
    if (direction === -1 && !beforeId) return
    setBusy(true)
    setNotice(null)
    try {
      await responseData(await fetch(`${endpoint}/${encodeURIComponent(lesson.id)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ moduleId: lesson.moduleId, beforeLessonId: beforeId || null }),
      }))
      await refreshAfterSave('Lesson moved.')
    } catch (failure) {
      setNotice({ text: failure instanceof Error ? failure.message : 'Could not move the lesson.', error: true })
    } finally { setBusy(false) }
  }

  const targetLessons = groupedModules.find(module => module.id === moduleId)?.lessonGroups
    .map(group => group.lesson).filter(lesson => lesson.id !== editor?.lesson?.id) || []
  const dialogTitles = { add: 'Add a lesson', edit: 'Edit lesson', move: 'Move lesson', remove: 'Remove lesson?', link: 'Associate with a lesson' }

  function renderLesson(lesson: Lesson, position?: { index: number; siblings: Lesson[] }) {
    return <>
      <div className="flex items-start gap-3 sm:gap-4">
        {position && <div className="w-20 shrink-0 overflow-hidden rounded-md border bg-muted sm:w-28"><LessonCover lesson={lesson} course={course} /></div>}
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            {position && <span className="text-xs text-muted-foreground">Lesson {position.index + 1}</span>}
            <Badge variant="secondary" className="text-[10px]">{lesson.type.charAt(0) + lesson.type.slice(1).toLowerCase()}</Badge>
          </div>
          <Link href={`/watch/${encodeURIComponent(lesson.id)}?course=${encodeURIComponent(course.slug)}`} className="break-words text-sm font-medium hover:underline">{lesson.title}</Link>
          {position && <p className="mt-1 truncate text-xs text-muted-foreground" title={lesson.fileName}>{lesson.fileName}</p>}
        </div>
        {position && <div className="hidden shrink-0 items-center gap-1 sm:flex">
          <Button variant="ghost" size="icon" className="h-8 w-8" disabled={busy || position.index === 0} onClick={() => void moveOne(lesson, position.siblings, -1)} aria-label={`Move ${lesson.title} up`}><ArrowUp className="h-4 w-4" /></Button>
          <Button variant="ghost" size="icon" className="h-8 w-8" disabled={busy || position.index === position.siblings.length - 1} onClick={() => void moveOne(lesson, position.siblings, 1)} aria-label={`Move ${lesson.title} down`}><ArrowDown className="h-4 w-4" /></Button>
        </div>}
      </div>
      <div className={`mt-3 flex flex-wrap items-center gap-1 ${position ? 'sm:ml-32' : ''}`}>
        <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" disabled={busy} onClick={() => openEditor('edit', lesson)} aria-label={`Edit ${lesson.title}`}><PencilLine className="h-3.5 w-3.5" />Edit</Button>
        <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" disabled={busy} onClick={() => setCoverLesson(lesson)} aria-label={`Change thumbnail for ${lesson.title}`}><ImagePlus className="h-3.5 w-3.5" />Thumbnail</Button>
        {isLessonActivity(lesson.type) && (parentModules.length > 0 || lesson.parentLessonId) &&
          <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" disabled={busy} onClick={() => openEditor('link', lesson)} aria-label={`Associate ${lesson.title} with a lesson`}><Link2 className="h-3.5 w-3.5" />Associated lesson</Button>}
        {position && <>
          <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" disabled={busy} onClick={() => openEditor('move', lesson)} aria-label={`Move ${lesson.title}`}><ArrowUpDown className="h-3.5 w-3.5" />Move</Button>
          <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" disabled={busy} onClick={() => openEditor('add', undefined, lesson.moduleId, lesson.id)} aria-label={`Add lesson before ${lesson.title}`}><Plus className="h-3.5 w-3.5" />Add before</Button>
        </>}
        <Button variant="ghost" size="sm" className="h-8 px-2 text-xs text-destructive hover:text-destructive" disabled={busy} onClick={() => openEditor('remove', lesson)} aria-label={`Remove ${lesson.title}`}><Trash2 className="h-3.5 w-3.5" />Remove</Button>
      </div>
    </>
  }

  return (
    <div className="min-h-screen bg-background">
      <Header showSearchFilter={false} showBackButton backHref="/" backLabel="Library" />
      <main className="container mx-auto max-w-5xl space-y-6 px-4 py-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-2">
            <p className="text-sm font-medium text-muted-foreground">Course settings</p>
            <h1 className="break-words text-2xl font-semibold tracking-tight">{courseTitle}</h1>
            <p className="text-sm text-muted-foreground">Add lessons anywhere in your course, edit their details, or change their order.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" asChild><Link href={`/course/${encodeURIComponent(course.slug)}/exercises/new`}>Create exercise from PDF</Link></Button>
            {lessonCount > 0 && <Button variant="outline" asChild><Link href={`/course/${encodeURIComponent(course.slug)}`}><ArrowLeft className="h-4 w-4" />Open course</Link></Button>}
            <Button onClick={() => openEditor('add')} disabled={busy}><Plus className="h-4 w-4" />Add lesson</Button>
          </div>
        </div>

        {notice && <div role={notice.error ? 'alert' : 'status'} className={`flex items-start gap-2 rounded-lg border px-4 py-3 text-sm ${notice.error ? 'border-destructive/30 text-destructive' : 'border-primary/30 text-primary'}`}>
          {!notice.error && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />}{notice.text}
        </div>}

        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          <span>{lessonCount} {lessonCount === 1 ? 'lesson' : 'lessons'}</span><span aria-hidden="true">·</span>
          <span>{modules.length} {modules.length === 1 ? 'module' : 'modules'}</span>
          {busy && !editor && <Loader2 className="h-4 w-4 animate-spin" aria-label="Saving changes" />}
        </div>

        {modules.length === 0 && <Card><CardContent className="space-y-3 py-12 text-center">
          <Film className="mx-auto h-9 w-9 text-muted-foreground" />
          <h2 className="text-lg font-semibold">Add your first lesson</h2>
          <p className="text-sm text-muted-foreground">Upload a video and give it a title. OfflineAcademy will create its thumbnail automatically.</p>
          <Button onClick={() => openEditor('add')} disabled={busy}><Plus className="h-4 w-4" />Add lesson</Button>
        </CardContent></Card>}

        {groupedModules.map(module => {
          const siblings = module.lessonGroups.map(group => group.lesson)
          const count = module.lessonGroups.reduce((total, group) => total + 1 + group.activities.length, 0)
          return <Card key={module.id}>
            <CardHeader className="flex-row items-center justify-between gap-3 space-y-0 border-b p-4 sm:px-5">
              <div className="min-w-0"><CardTitle className="break-words text-base">{module.name}</CardTitle><p className="mt-1 text-xs text-muted-foreground">{count} {count === 1 ? 'lesson' : 'lessons'}</p></div>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => openEditor('add', undefined, module.id)} aria-label={`Add lesson to ${module.name}`}><Plus className="h-4 w-4" /><span className="hidden sm:inline">Add lesson</span></Button>
            </CardHeader>
            <CardContent className="p-0">
              {count === 0 && <p className="px-5 py-8 text-center text-sm text-muted-foreground">No lessons in this module yet.</p>}
              <ol className="divide-y">
                {module.lessonGroups.map(({ lesson, activities }, index) => <li key={lesson.id} className="px-4 py-4 sm:px-5">
                  {renderLesson(lesson, { index, siblings })}
                  {activities.length > 0 && <ul className="ml-4 mt-3 space-y-4 border-l border-border pl-4 sm:ml-32" aria-label={`Activities for ${lesson.title}`}>
                    {activities.map(activity => <li key={activity.id}>{renderLesson(activity)}</li>)}
                  </ul>}
                </li>)}
              </ol>
            </CardContent>
          </Card>
        })}
      </main>

      <Dialog open={Boolean(editor)} onOpenChange={open => { if (!open && !busy) setEditor(null) }}>
        <DialogContent closeDisabled={busy} className="max-w-xl">
          <DialogTitle>{editor && dialogTitles[editor.mode]}</DialogTitle>
          <DialogDescription>{editor?.mode === 'add'
            ? 'Upload your video, then choose where the lesson belongs.'
            : editor?.mode === 'move' ? 'Choose a module and the lesson this should appear before.'
            : editor?.mode === 'link' ? 'Choose where this exercise or quiz appears in the course content.'
            : editor?.mode === 'remove' ? 'This removes the lesson and its saved progress, notes, attachments, and bookmarks. Shared files stay in Course Files. Any linked exercises or quizzes become standalone. Original imported files stay on disk. Uploaded videos are deleted. This cannot be undone.'
            : 'Update the lesson title and optionally upload a new thumbnail.'}</DialogDescription>
          <form onSubmit={save} className="mt-5 space-y-5">
            {(editor?.mode === 'move' || editor?.mode === 'remove' || editor?.mode === 'link') && <p className="break-words rounded-md bg-muted px-3 py-2 text-sm font-medium">{editor.lesson?.title}</p>}
            {editor?.mode === 'link' && (
              <div className="space-y-2">
                <Label htmlFor="activity-parent">Associated lesson</Label>
                <select
                  id="activity-parent"
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={parentLessonId}
                  onChange={event => setParentLessonId(event.target.value)}
                  disabled={busy}
                >
                  <option value={STANDALONE}>Standalone</option>
                  {parentModules.map(module => <optgroup key={module.id} label={module.name}>
                    {module.lessons.map(lesson => <option key={lesson.id} value={lesson.id}>{lesson.title}</option>)}
                  </optgroup>)}
                </select>
              </div>
            )}
            {(editor?.mode === 'add' || editor?.mode === 'edit') && <>
              {editor.mode === 'add' && <div className="space-y-2">
                <Label htmlFor="lesson-video">Lesson video</Label>
                <Input id="lesson-video" type="file" accept={VIDEO_ACCEPT} required disabled={busy} onChange={event => {
                  const file = event.target.files?.[0] || null
                  setVideo(file)
                  if (file && !title.trim()) setTitle(file.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').slice(0, 200))
                }} />
                <p className="text-xs text-muted-foreground">MP4, WebM, MKV, MOV, AVI, M4V, FLV or WMV. MP4 and WebM work best in browsers.</p>
              </div>}
              <div className="space-y-2"><Label htmlFor="lesson-title">Lesson title</Label><Input id="lesson-title" value={title} onChange={event => setTitle(event.target.value)} maxLength={200} placeholder="e.g. Understanding the basics" required disabled={busy} /></div>
              <div className="space-y-2">
                <Label htmlFor="lesson-thumbnail">Thumbnail <span className="font-normal text-muted-foreground">(optional)</span></Label>
                <Input id="lesson-thumbnail" type="file" accept="image/jpeg,image/png,image/webp,image/gif" disabled={busy} onChange={event => setThumbnail(event.target.files?.[0] || null)} />
                {thumbnailPreview && <img src={thumbnailPreview} alt="New lesson thumbnail preview" className="aspect-video w-40 rounded-md border object-cover" />}
                <p className="text-xs text-muted-foreground">JPG, PNG, WebP or GIF, up to 10 MB. {editor.mode === 'add' ? 'Leave empty for an automatic thumbnail.' : 'Leave empty to keep the current thumbnail.'}</p>
              </div>
            </>}
            {(editor?.mode === 'add' || editor?.mode === 'move') && <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2"><Label htmlFor="lesson-module">Module</Label><Select value={moduleId} disabled={busy || modules.length === 0} onValueChange={value => { setModuleId(value); setBeforeLessonId(END) }}>
                <SelectTrigger id="lesson-module"><SelectValue /></SelectTrigger><SelectContent>{modules.length === 0 ? <SelectItem value={NEW_MODULE}>Lessons</SelectItem> : modules.map(module => <SelectItem key={module.id} value={module.id}>{module.name}</SelectItem>)}</SelectContent>
              </Select></div>
              <div className="space-y-2"><Label htmlFor="lesson-position">Position</Label><Select value={beforeLessonId} disabled={busy} onValueChange={setBeforeLessonId}>
                <SelectTrigger id="lesson-position"><SelectValue /></SelectTrigger><SelectContent><SelectItem value={END}>At the end</SelectItem>{targetLessons.map((lesson, index) => <SelectItem key={lesson.id} value={lesson.id}>Before {index + 1}. {lesson.title}</SelectItem>)}</SelectContent>
              </Select></div>
            </div>}
            {uploadProgress !== null && <div className="space-y-2" role="status"><div className="flex justify-between text-sm"><span>{uploadProgress < 100 ? 'Uploading video…' : 'Finishing lesson…'}</span><span>{uploadProgress}%</span></div><Progress value={uploadProgress} aria-label="Video upload progress" /><p className="text-xs text-muted-foreground">Keep this page open until the lesson has been added.</p></div>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <div className="flex justify-end gap-2 border-t pt-4">
              <Button type="button" variant="outline" disabled={busy && (uploadProgress === null || uploadProgress >= 100)} onClick={() => {
                if (busy) uploadController.current?.abort()
                else setEditor(null)
              }}>{busy && uploadProgress !== null ? 'Cancel upload' : 'Cancel'}</Button>
              <Button type="submit" variant={editor?.mode === 'remove' ? 'destructive' : 'default'} disabled={busy}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : editor?.mode === 'add' ? <Upload className="h-4 w-4" /> : editor?.mode === 'remove' ? <Trash2 className="h-4 w-4" /> : null}
                {busy ? 'Saving…' : editor?.mode === 'add' ? 'Add lesson' : editor?.mode === 'move' ? 'Move lesson' : editor?.mode === 'remove' ? 'Remove lesson' : 'Save changes'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      <CoverEditor course={course} lesson={coverLesson || undefined} open={Boolean(coverLesson)} onOpenChange={open => { if (!open) setCoverLesson(null) }} onSaved={async () => {
        setCoverLesson(null)
        try { await reload(); setNotice({ text: 'Lesson thumbnail updated.' }) }
        catch { setNotice({ text: 'Thumbnail saved. Reload this page to see the latest lesson list.', error: true }) }
      }} />
    </div>
  )
}
