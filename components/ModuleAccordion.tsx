'use client'

import * as React from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
} from '@/components/ui/accordion'
import { Button } from '@/components/ui/button'
import {
  CheckCircle2,
  Circle,
  FileText,
  Film,
  Image as ImageIcon,
  Loader2,
  Music,
  HelpCircle,
} from 'lucide-react'
import { cn, formatDuration, formatTime } from '@/lib/utils'
import { LessonCover } from '@/components/LessonCover'
import { groupCourseLessons } from '@/lib/course-lesson-groups'

interface SidebarLesson {
  id: string
  title: string
  type: string
  duration: number | null
  moduleId: string
  parentLessonId: string | null
  filePath?: string | null
  thumbnail?: string | null
  progress?: {
    completed: boolean
    position: number
    lastWatched: Date | string | null
  } | null
}

interface ModuleAccordionProps {
  courseId: string
  modules: Array<{
    id: string
    name: string
    slug: string
    order: number
    lessons: SidebarLesson[]
  }>
  currentLessonId?: string
  courseSlug: string
  courseName?: string
  courseThumbnail?: string | null
}

const lessonTypeIcons: Record<string, React.ReactNode> = {
  VIDEO: <Film className="h-4 w-4 text-destructive" />,
  AUDIO: <Music className="h-4 w-4 text-muted-foreground" />,
  PDF: <FileText className="h-4 w-4 text-muted-foreground" />,
  MARKDOWN: <FileText className="h-4 w-4 text-muted-foreground" />,
  HTML: <FileText className="h-4 w-4 text-muted-foreground" />,
  IMAGE: <ImageIcon className="h-4 w-4 text-primary" />,
  EXERCISE: <FileText className="h-4 w-4 text-primary" />,
  QUIZ: <HelpCircle className="h-4 w-4 text-warning" />,
  OTHER: <FileText className="h-4 w-4 text-muted-foreground" />,
}

async function saveProgress(payload: {
  lessonId: string
  courseId: string
  moduleId: string
  position: number
  completed: boolean
}) {
  const response = await fetch('/api/progress', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })

  if (!response.ok) {
    throw new Error('Failed to save progress')
  }
}

export function ModuleAccordion({ modules, currentLessonId, courseSlug, courseId, courseName, courseThumbnail }: ModuleAccordionProps) {
  const router = useRouter()
  const [savingLessonIds, setSavingLessonIds] = React.useState<Record<string, boolean>>({})
  const [savingModuleIds, setSavingModuleIds] = React.useState<Record<string, boolean>>({})

  const groupedModules = React.useMemo(() => groupCourseLessons(modules)
    .filter(module => module.lessonGroups.length > 0 || module.lessons.length === 0)
    .map(module => ({
      ...module,
      lessons: module.lessonGroups.flatMap(({ lesson, activities }) => [lesson, ...activities]),
    })), [modules])
  const currentModuleId = groupedModules.find(module => module.lessons.some(lesson => lesson.id === currentLessonId))?.id
  const openModuleId = React.useMemo(() => {
    if (!currentModuleId) return undefined
    return [currentModuleId]
  }, [currentModuleId])

  const toggleLessonDone = React.useCallback(async (lesson: SidebarLesson) => {
    const wasCompleted = Boolean(lesson.progress?.completed)
    const nextCompleted = !wasCompleted
    const position = nextCompleted
      ? Math.max(lesson.progress?.position || 0, lesson.duration || 0)
      : (lesson.progress?.position || 0)

    setSavingLessonIds((prev) => ({ ...prev, [lesson.id]: true }))
    try {
      await saveProgress({
        lessonId: lesson.id,
        courseId,
        moduleId: lesson.moduleId,
        position,
        completed: nextCompleted,
      })
      router.refresh()
    } catch (error) {
      console.error('Failed to toggle lesson done:', error)
    } finally {
      setSavingLessonIds((prev) => {
        const next = { ...prev }
        delete next[lesson.id]
        return next
      })
    }
  }, [courseId, router])

  const toggleModuleDone = React.useCallback(async (moduleId: string, editable: SidebarLesson[]) => {
    const nextCompleted = !editable.every(lesson => lesson.progress?.completed)

    setSavingModuleIds((prev) => ({ ...prev, [moduleId]: true }))
    try {
      for (const lesson of editable) {
        const position = nextCompleted
          ? Math.max(lesson.progress?.position || 0, lesson.duration || 0)
          : (lesson.progress?.position || 0)

        await saveProgress({
          lessonId: lesson.id,
          courseId,
          moduleId: lesson.moduleId,
          position,
          completed: nextCompleted,
        })
      }
      router.refresh()
    } catch (error) {
      console.error('Failed to toggle module done:', error)
    } finally {
      setSavingModuleIds((prev) => {
        const next = { ...prev }
        delete next[moduleId]
        return next
      })
    }
  }, [courseId, router])

  const [openModules, setOpenModules] = React.useState<string[] | undefined>(openModuleId)

  React.useEffect(() => {
    setOpenModules(openModuleId)
  }, [openModuleId])

  function renderLesson(lesson: SidebarLesson, nested = false) {
    const isCurrent = currentLessonId === lesson.id
    const isCompleted = Boolean(lesson.progress?.completed)
    const progress = lesson.progress
    const hasProgress = progress && progress.position > 0 && !isCompleted
    const progressPercent = lesson.duration && progress ? Math.round((progress.position / lesson.duration) * 100) : 0
    const isSavingLesson = Boolean(savingLessonIds[lesson.id])
    const watchHref = `/watch/${lesson.id}?course=${encodeURIComponent(courseSlug)}`

    return (
      <div className={cn(
        'flex items-start gap-2 rounded-lg px-2 py-2 transition-colors hover:bg-accent',
        isCurrent && 'border border-primary/30 bg-primary/10',
        isCompleted && 'opacity-60'
      )}>
        <Link href={watchHref} aria-current={isCurrent ? 'page' : undefined} className="flex min-w-0 flex-1 items-start gap-3">
          {!nested && (
            <div className="relative mt-0.5 h-10 w-16 shrink-0 overflow-hidden rounded-md bg-muted">
              <LessonCover lesson={lesson} course={{ name: courseName || courseSlug, thumbnail: courseThumbnail }} />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className={cn(
              'truncate font-medium',
              nested && 'text-sm',
              isCompleted && 'line-through text-muted-foreground',
              isCurrent && 'text-primary'
            )}>{lesson.title}</p>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              {lessonTypeIcons[lesson.type] || lessonTypeIcons.OTHER}
              <span className="capitalize">{lesson.type.toLowerCase()}</span>
              {lesson.duration ? (
                <>
                  <span>•</span>
                  <span>{formatDuration(lesson.duration)}</span>
                </>
              ) : null}
              {hasProgress && lesson.duration && (
                <>
                  <span>•</span>
                  <span>{formatTime(progress.position)} / {formatDuration(lesson.duration)}</span>
                </>
              )}
            </div>
            {hasProgress && lesson.duration && (
              <div className="mt-1 h-1 w-32 rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary transition-all" style={{ width: progressPercent + '%' }} />
              </div>
            )}
          </div>
        </Link>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn('mt-0.5 h-8 w-8 shrink-0 rounded-full',
            isCompleted ? 'text-primary hover:bg-primary/10 hover:text-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}
          onClick={() => toggleLessonDone(lesson)}
          disabled={isSavingLesson || lesson.type === 'EXERCISE'}
          aria-label={lesson.type === 'EXERCISE' ? (isCompleted ? 'Exercise completed' : 'Exercise incomplete') : isCompleted ? 'Mark lesson incomplete' : 'Mark lesson complete'}
          title={lesson.type === 'EXERCISE' ? 'Complete an attempt to finish this lesson' : isCompleted ? 'Mark lesson incomplete' : 'Mark lesson complete'}
        >
          {isSavingLesson ? <Loader2 className="h-4 w-4 animate-spin" /> : isCompleted ? <CheckCircle2 className="h-4 w-4" /> : <Circle className="h-4 w-4" />}
        </Button>
      </div>
    )
  }

  return (
    <Accordion type="multiple" className="w-full" value={openModules} onValueChange={setOpenModules}>
      {groupedModules.map((module) => {
        const completedCount = module.lessons.filter((lesson) => lesson.progress?.completed).length
        const editable = module.lessons.filter(lesson => lesson.type !== 'EXERCISE')
        const allCompleted = editable.length > 0 && editable.every(lesson => lesson.progress?.completed)
        const isSavingModule = Boolean(savingModuleIds[module.id])
        const isCurrentModule = currentModuleId === module.id

        return (
          <AccordionItem key={module.id} value={module.id}>
            <AccordionTrigger className="py-3 text-left font-medium hover:bg-accent rounded-lg px-2">
              <div className="flex min-w-0 flex-1 items-center gap-2 pr-2">
                <span className="text-sm text-muted-foreground font-mono">
                  {String(module.order + 1).padStart(2, '0')}
                </span>
                <span className="min-w-0 flex-1 truncate" title={module.name}>{module.name}</span>
                {isCurrentModule ? (
                  <span className="shrink-0 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-xs text-primary">
                    Now Playing
                  </span>
                ) : (
                  <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                    {completedCount}/{module.lessons.length}
                  </span>
                )}
              </div>
            </AccordionTrigger>
            <AccordionContent className="pt-0 pb-2">
              <div className="space-y-2 pl-2 border-l border-border/50 ml-2">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-secondary/30 px-2 py-2">
                  <p className="text-xs text-muted-foreground">
                    {completedCount}/{module.lessons.length} done
                  </p>
                  <Button
                    type="button"
                    variant={allCompleted ? 'outline' : 'secondary'}
                    size="sm"
                    onClick={() => toggleModuleDone(module.id, editable)}
                    disabled={isSavingModule || !editable.length}
                    title={editable.length < module.lessons.length ? 'Exercise completion is recorded when an attempt is graded.' : undefined}
                    className="h-8 gap-1.5 px-2 text-xs"
                    aria-label={allCompleted ? 'Mark module incomplete' : 'Mark module done'}
                  >
                    {isSavingModule ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : allCompleted ? (
                      <Circle className="h-4 w-4" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4" />
                    )}
                    {allCompleted ? 'Clear completion' : 'Mark all done'}
                  </Button>
                </div>

                <ul className="space-y-2" aria-label="Lessons">
                  {module.lessonGroups.map(({ lesson, activities }) => (
                    <li key={lesson.id}>
                      {renderLesson(lesson)}
                      {activities.length > 0 && (
                        <ul className="ml-6 mt-1 space-y-1 border-l border-border pl-2" aria-label={`Activities for ${lesson.title}`}>
                          {activities.map(activity => <li key={activity.id}>{renderLesson(activity, true)}</li>)}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            </AccordionContent>
          </AccordionItem>
        )
      })}
    </Accordion>
  )
}
