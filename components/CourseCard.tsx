'use client'

import * as React from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  Clock,
  CheckCircle,
  EllipsisVertical,
  PencilLine,
  Trash2,
  Bomb,
  Star,
  Tags,
  FolderPlus,
  BrainCircuit,
  Loader2,
  ImagePlus,
  Settings,
} from 'lucide-react'
import { VideoCamera, ViewGrid } from 'iconoir-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent, CardFooter } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { getCourseDisplayName } from '@/lib/course-display'
import { CourseCover } from '@/components/CourseCover'
import { CoverEditor } from '@/components/CoverEditor'

interface CourseCardProps {
  course: {
    id: string
    name: string
    displayName?: string | null
    slug: string
    thumbnail: string | null
    description: string | null
    favorited?: boolean
    tags?: Array<{ id: string; name: string; color?: string | null }>
    _count?: { modules: number; lessons: number }
    progress?: {
      completedLessons: number
      totalLessons: number
      percentage: number
      lastWatched: Date | string | null
    }
  }
  onChanged?: () => void | Promise<void>
}

export function CourseCard({ course, onChanged }: CourseCardProps) {
  const router = useRouter()
  const [coverEditorOpen, setCoverEditorOpen] = React.useState(false)
  const [quickAction, setQuickAction] = React.useState<'tag' | 'category' | null>(null)
  const [quickActionValue, setQuickActionValue] = React.useState('')
  const [quickActionError, setQuickActionError] = React.useState<string | null>(null)
  const [quizStatus, setQuizStatus] = React.useState<'idle' | 'running' | 'success' | 'error'>('idle')
  const [quizMessage, setQuizMessage] = React.useState<string | null>(null)
  const { progress, _count } = course
  const courseTitle = getCourseDisplayName(course)
  const percentage = progress?.percentage || 0
  const completed = progress?.completedLessons || 0
  const total = progress?.totalLessons || _count?.lessons || 0
  const lastWatched = progress?.lastWatched
  const visibleTags = course.tags || []
  const categoryTags = visibleTags.filter((tag) => tag.name.startsWith('category:'))
  const plainTags = visibleTags.filter((tag) => !tag.name.startsWith('category:'))

  const refreshLibrary = async () => {
    await onChanged?.()
    router.refresh()
  }

  const patchCourse = async (payload: Record<string, unknown>) => {
    const response = await fetch(`/api/courses/${course.slug}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })

    if (!response.ok) {
      const data = await response.json().catch(() => ({}))
      throw new Error(data?.error || 'Failed to update course')
    }

    await refreshLibrary()
  }

  const handleToggleFavorite = async () => {
    try {
      await patchCourse({ favorited: !course.favorited })
    } catch (error) {
      console.error('Toggle favorite failed:', error)
      window.alert('Could not update the favorite. Try again.')
    }
  }

  const startQuickAction = (mode: 'tag' | 'category') => {
    setQuickAction(mode)
    setQuickActionValue('')
    setQuickActionError(null)
  }

  const submitQuickAction = async () => {
    if (!quickAction) return
    const trimmed = quickActionValue.trim().replace(/\s+/g, ' ')
    if (!trimmed) {
      setQuickActionError(quickAction === 'tag' ? 'Type a tag first.' : 'Type a category first.')
      return
    }

    try {
      await patchCourse({ tagId: quickAction === 'category' ? `category:${trimmed}` : trimmed })
      setQuickAction(null)
      setQuickActionValue('')
      setQuickActionError(null)
    } catch (error) {
      console.error(`${quickAction} add failed:`, error)
      setQuickActionError(quickAction === 'tag' ? 'Tag did not stick. Try again.' : 'Category did not stick. Try again.')
    }
  }

  const handleRename = async () => {
    const nextName = window.prompt('Rename course', courseTitle)
    if (nextName === null) return

    const trimmed = nextName.trim()
    if (!trimmed || trimmed === courseTitle) return

    try {
      const response = await fetch(`/api/courses/${course.slug}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: trimmed }),
      })

      if (!response.ok) {
        throw new Error('Failed to rename course')
      }

      await refreshLibrary()
    } catch (error) {
      console.error('Rename course failed:', error)
      window.alert('Could not rename the course. Try again.')
    }
  }

  const handleDelete = async (scope: 'library' | 'disk') => {
    const isDiskDelete = scope === 'disk'
    const confirmationMessage = isDiskDelete
      ? `Delete "${courseTitle}" from disk?\n\nThis permanently removes the course folder and all library records. This cannot be undone.`
      : `Delete "${courseTitle}" from the library?\n\nThis hides the course from the app but keeps its files on disk.`

    const confirmed = window.confirm(confirmationMessage)
    if (!confirmed) return

    try {
      const response = await fetch(`/api/courses/${course.slug}?scope=${scope}`, {
        method: 'DELETE',
      })

      if (!response.ok) {
        throw new Error(`Failed to delete course (${scope})`)
      }

      await refreshLibrary()
    } catch (error) {
      console.error('Delete course failed:', error)
      window.alert(
        isDiskDelete
          ? 'Could not delete the course files. Check that the course directory is writable.'
          : 'Could not remove the course from the library. Try again.'
      )
    }
  }

  const clearQuiz = async () => {
    const confirmed = window.confirm(`Clear all quizzes for "${courseTitle}"? This cannot be undone.`)
    if (!confirmed) return

    setQuizStatus('running')
    setQuizMessage('Clearing quizzes...')
    try {
      const response = await fetch(`/api/courses/${course.slug}/quiz`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'clear', module: '__all__' }),
      })

      const data = await response.json()
      if (!response.ok) {
        throw new Error(data?.error || 'Failed to clear quizzes')
      }

      await onChanged?.()
      router.refresh()
      setQuizStatus('success')
      setQuizMessage(`Cleared all quizzes for ${courseTitle}`)
    } catch (error) {
      console.error('Clear quiz failed:', error)
      setQuizStatus('error')
      setQuizMessage(error instanceof Error ? error.message : 'Failed to clear quizzes.')
    }
  }

  const handleRegenerateQuiz = async () => {
    setQuizStatus('running')
    setQuizMessage('Regenerating quizzes with QuizAPI...')
    try {
      const response = await fetch(`/api/courses/${course.slug}/quiz`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'regenerate', source: 'quizapi', difficulty: 'medium' }),
      })

      const data = await response.json()

      if (!response.ok) {
        throw new Error(data?.error || 'Failed to regenerate quizzes')
      }

      const regenerated = data.results?.filter((item: { status: string }) => item.status === 'ok').length
      await onChanged?.()
      router.refresh()
      setQuizStatus('success')
      setQuizMessage(`QuizAPI regenerated ${regenerated ?? 'the'} module quiz set.`)
    } catch (error) {
      console.error('Regenerate quiz failed:', error)
      setQuizStatus('error')
      setQuizMessage(error instanceof Error ? error.message : 'Quiz regeneration failed.')
    }
  }

  return (
    <article className="block">
      <Card className="group relative flex h-full flex-col overflow-hidden transition-colors hover:border-input">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="absolute right-3 top-3 z-30 h-9 w-9 bg-black/75 text-white hover:bg-black/90 hover:text-white"
              aria-label={`Course actions for ${courseTitle}`}
            >
              <EllipsisVertical className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuItem asChild>
              <Link href={`/course/${encodeURIComponent(course.slug)}/settings`} className="gap-2">
                <Settings className="h-4 w-4" />
                Course settings
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setCoverEditorOpen(true)} className="gap-2">
              <ImagePlus className="h-4 w-4" />
              Change cover
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={handleToggleFavorite} className="gap-2">
              <Star className={course.favorited ? 'h-4 w-4 fill-current text-warning' : 'h-4 w-4'} />
              {course.favorited ? 'Unpin favorite' : 'Pin favorite'}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={(event) => { event.preventDefault(); startQuickAction('tag') }} className="gap-2">
              <Tags className="h-4 w-4" />
              Add tag
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={(event) => { event.preventDefault(); startQuickAction('category') }} className="gap-2">
              <FolderPlus className="h-4 w-4" />
              Add category
            </DropdownMenuItem>
            {quickAction && (
              <div className="px-2 py-2" onClick={(event) => event.stopPropagation()}>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  {quickAction === 'tag' ? 'New tag' : 'New category'}
                </label>
                <Input
                  value={quickActionValue}
                  onChange={(event) => setQuickActionValue(event.target.value)}
                  onKeyDown={(event) => {
                    event.stopPropagation()
                    if (event.key === 'Enter') submitQuickAction()
                    if (event.key === 'Escape') setQuickAction(null)
                  }}
                  placeholder={quickAction === 'tag' ? 'e.g. linux' : 'e.g. Cloud'}
                  className="mb-2" aria-label={quickAction === 'tag' ? 'New tag' : 'New category'}
                  autoFocus
                />
                {quickActionError && <p className="mb-2 text-xs text-destructive">{quickActionError}</p>}
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="ghost" size="sm" onClick={() => setQuickAction(null)}>Cancel</Button>
                  <Button type="button" size="sm" onClick={submitQuickAction}>Save</Button>
                </div>
              </div>
            )}
            <DropdownMenuItem onSelect={clearQuiz} disabled={quizStatus === 'running'} className="gap-2">
              {quizStatus === 'running' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {quizStatus === 'running' ? 'Clearing...' : 'Clear Quiz'}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={handleRegenerateQuiz} disabled={quizStatus === 'running'} className="gap-2">
              {quizStatus === 'running' ? <Loader2 className="h-4 w-4 animate-spin" /> : <BrainCircuit className="h-4 w-4" />}
              {quizStatus === 'running' ? 'Regenerating...' : 'Regenerate Quiz'}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={handleRename} className="gap-2">
              <PencilLine className="h-4 w-4" />
              Rename
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => handleDelete('library')} className="gap-2 text-destructive focus:text-destructive">
              <Trash2 className="h-4 w-4" />
              Delete from library
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => handleDelete('disk')} className="gap-2 text-destructive focus:text-destructive">
              <Bomb className="h-4 w-4" />
              Delete from disk
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Link href={'/course/' + course.slug} className="absolute inset-0 z-10 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" aria-label={`Open ${courseTitle}`}>
          <span className="sr-only">Open {courseTitle}</span>
        </Link>

        {/* Saved images fall back to a local illustration if unavailable. */}
        <div className="relative aspect-video overflow-hidden rounded-t-lg bg-muted">
          <CourseCover title={courseTitle} thumbnail={course.thumbnail} />
          <Button type="button" variant="ghost" size="sm" onClick={() => setCoverEditorOpen(true)}
            className="absolute bottom-3 right-3 z-30 h-8 gap-1.5 rounded-md border border-white/20 bg-black/75 px-2.5 text-xs text-white hover:bg-black/90 hover:text-white"
            aria-label={`Change cover for ${courseTitle}`}>
            <ImagePlus className="h-3.5 w-3.5" />Cover
          </Button>

          {/* Quiz regeneration overlay */}
          {quizStatus === 'running' && (
            <div className="absolute inset-x-3 bottom-3 z-30 rounded-lg border border-primary/30 bg-background p-3 shadow-lg">
              <div className="mb-2 flex items-center gap-2 text-xs font-medium text-primary">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Regenerating quiz with QuizAPI...
              </div>
              <Progress value={70} className="h-1.5" />
            </div>
          )}

          {/* Completion / favorite badges */}
          <div className="absolute right-14 top-3 z-20 flex flex-col items-end gap-2">
            {course.favorited && (
              <Badge variant="warning" className="bg-card">
                <Star className="h-3 w-3 fill-current" />
                Pinned
              </Badge>
            )}
            {percentage === 100 && total > 0 && (
              <Badge variant="success" className="bg-card">
                <CheckCircle className="h-3 w-3" />
                Complete
              </Badge>
            )}
          </div>

        </div>

        {/* Content */}
        <CardContent className="relative z-0 flex flex-1 flex-col p-5">
          <h3 className="mb-2 line-clamp-2 text-base font-semibold">{courseTitle}</h3>

          {course.description && (
            <p className="mb-4 flex-1 line-clamp-2 text-sm text-muted-foreground">{course.description}</p>
          )}

          {visibleTags.length > 0 && (
            <div className="mb-4 flex flex-wrap gap-1.5">
              {categoryTags.slice(0, 2).map((tag) => (
                <Badge key={tag.id} variant="secondary">
                  {tag.name.replace(/^category:/, '')}
                </Badge>
              ))}
              {plainTags.slice(0, 3).map((tag) => (
                <Badge key={tag.id} variant="outline">
                  {tag.name}
                </Badge>
              ))}
              {visibleTags.length > 5 && (
                <Badge variant="outline">+{visibleTags.length - 5}</Badge>
              )}
            </div>
          )}

          {/* Stats with Iconoir icons */}
          <div className="mb-4 flex flex-wrap items-center gap-2.5 text-xs text-muted-foreground">
            {_count?.modules && (
              <span className="flex items-center gap-1.5">
                <ViewGrid className="h-3 w-3" />
                {_count.modules} modules
              </span>
            )}
            {total > 0 && (
              <span className="flex items-center gap-1.5">
                <VideoCamera className="h-3 w-3" />
                {total} lessons
              </span>
            )}
          </div>

          {quizMessage && quizStatus !== 'idle' && (
            <div className={`mb-4 rounded-lg border px-3 py-2 text-xs ${quizStatus === 'error' ? 'border-destructive/30 bg-destructive/10 text-destructive' : 'border-primary/30 bg-primary/10 text-primary'}`}>
              {quizMessage}
            </div>
          )}

          {/* Course progress */}
          {total > 0 && (
            <div className="mb-4">
              <div className="mb-1.5 flex justify-between text-xs text-muted-foreground">
                <span>{completed} / {total} lessons</span>
                <span className="font-semibold text-primary">{Math.round(percentage)}%</span>
              </div>
              <Progress value={percentage} className="h-1.5" />
            </div>
          )}
        </CardContent>

        {/* Footer */}
        {lastWatched && (
          <CardFooter className="px-5 pb-4 pt-0">
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Clock className="h-3 w-3" />
              Last: {new Date(lastWatched).toLocaleDateString()}
            </span>
          </CardFooter>
        )}
      </Card>
      <CoverEditor course={course} open={coverEditorOpen} onOpenChange={setCoverEditorOpen} onSaved={refreshLibrary} />
    </article>
  )
}
