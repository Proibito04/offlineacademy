'use client'

import * as React from 'react'
import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { CourseActions } from '@/app/course/[slug]/CourseActions'
import { VideoPlayer } from '@/components/VideoPlayer'
import { LessonEndScreen } from '@/components/LessonEndScreen'
import { LessonMaterials, type LessonMaterial } from '@/components/LessonMaterials'
import { LessonNotebook } from '@/components/LessonNotebook'
import { LessonTranscript, useLessonTranscript, type LessonTranscriptView } from '@/components/LessonTranscript'
import { courseFileUrl } from '@/lib/course-file-url'
import { saveProgressFn, markCompleteFn } from '@/lib/watch-progress'
import { getLessonThumbnailUrl } from '@/lib/lesson-thumbnail'
import { getCourseDisplayName } from '@/lib/course-display'
import { isLessonActivity } from '@/lib/course-lesson-groups'
import { CoverEditor } from '@/components/CoverEditor'
import { ModuleAccordion } from '@/components/ModuleAccordion'
import { LessonBookmarks } from '@/components/LessonBookmarks'
import { QuizPlayer } from '@/components/QuizPlayer'
import { ExercisePlayer } from '@/components/ExercisePlayer'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import {
  BookOpen, ChevronLeft, ChevronRight,
  Film, Music, FileText, Image as ImageIcon, HelpCircle, ImagePlus,
} from 'lucide-react'
import Link from 'next/link'
import { formatDuration, formatTime } from '@/lib/utils'
import type { VideoPlayerType } from '@/lib/video-player-settings'

interface SubtitleTrackType {
  id?: string
  src: string
  lang: string
  label: string
  format?: string
  isDefault: boolean
}

interface LessonType {
  id: string
  title: string
  slug: string
  order: number
  moduleId: string
  module: { name: string; courseId?: string; id: string }
  type: string
  duration: number | null
  filePath: string
  thumbnail: string | null
  subtitlePath: string | null
  subtitles?: SubtitleTrackType[]
  contentPath?: string | null
  resources?: LessonMaterial[]
  progress?: { completed: boolean; position: number; lastWatched: string } | null
  quiz?: {
    version: 1
    source: 'quizapi' | 'the-trivia-api'
    topic: string
    title: string
    description: string
    fetchedAt: string
    updatedAt: string
    questions: Array<{
      id: string
      prompt: string
      options: string[]
      answerIndex: number
      explanation?: string
    }>
  } | null
}

interface CourseType {
  id: string
  slug: string
  name: string
  displayName?: string | null
  favorited?: boolean
  thumbnail?: string | null
  modules: Array<{
    id: string
    name: string
    slug: string
    order: number
    lessons: Array<{
      id: string
      title: string
      slug: string
      order: number
      type: string
      duration: number | null
      moduleId: string
      parentLessonId: string | null
      thumbnail?: string | null
      filePath?: string | null
      progress?: { completed: boolean; position: number; lastWatched: Date | string | null } | null
    }>
  }>
  stats: {
    totalLessons: number
    completedLessons: number
    percentage: number
  }
}

interface WatchPageClientProps {
  initialData: {
    videoPlayer: VideoPlayerType
    lesson: LessonType
    course: CourseType
    prevLesson: { id: string; courseSlug: string } | null
    nextLesson: { id: string; courseSlug: string } | null
    currentIndex: number
    totalLessons: number
  }
}

const lessonTypeIcons: Record<string, React.ReactNode> = {
  VIDEO: <Film className="h-4 w-4 text-red-400" />,
  AUDIO: <Music className="h-4 w-4 text-muted-foreground" />,
  PDF: <FileText className="h-4 w-4 text-red-500" />,
  MARKDOWN: <FileText className="h-4 w-4 text-muted-foreground" />,
  HTML: <FileText className="h-4 w-4 text-muted-foreground" />,
  IMAGE: <ImageIcon className="h-4 w-4 text-primary" />,
  QUIZ: <HelpCircle className="h-4 w-4 text-amber-400" />,
  EXERCISE: <BookOpen className="h-4 w-4 text-primary" />,
  OTHER: <FileText className="h-4 w-4 text-muted-foreground" />,
}

function VideoContent({ lesson, courseTitle, lessonProgress, onSave, onEnd, onComplete, renderEndScreen, onTimeUpdate, seekRequest, playerType, poster, generatedTranscript }: {
  courseTitle: string
  poster: string
  playerType: VideoPlayerType
  lesson: { id: string; title: string; filePath: string; thumbnail: string | null; duration: number | null; subtitlePath: string | null; subtitles?: SubtitleTrackType[] }
  lessonProgress: { completed: boolean; position: number; lastWatched: string }
  onSave: (position: number) => void
  onEnd: (time: number) => void
  onComplete: (time: number) => void
  renderEndScreen: (onReplay: () => void) => React.ReactNode
  onTimeUpdate: (time: number) => void
  seekRequest: { time: number; nonce: number } | null
  generatedTranscript: LessonTranscriptView | null
}) {
  const subtitleTracks = React.useMemo(() => {
    const imported = lesson.subtitles && lesson.subtitles.length > 0
      ? lesson.subtitles.map(track => ({
        src: courseFileUrl(track.src),
        srcLang: track.lang,
        label: track.label,
        default: track.isDefault,
      }))
      : lesson.subtitlePath
        ? [{ src: courseFileUrl(lesson.subtitlePath), srcLang: 'en', label: 'English', default: true }]
        : []
    if (!generatedTranscript?.subtitleUrl || !generatedTranscript.language || generatedTranscript.stale) return imported
    const labels: Record<string, string> = { en: 'English', fr: 'French', it: 'Italian' }
    return [...imported, {
      src: generatedTranscript.subtitleUrl,
      srcLang: generatedTranscript.language,
      label: `${labels[generatedTranscript.language] || generatedTranscript.language} (Whisper)`,
      default: false,
    }]
  }, [lesson.subtitlePath, lesson.subtitles, generatedTranscript?.subtitleUrl, generatedTranscript?.language, generatedTranscript?.stale])

  return (
    <VideoPlayer
      key={lesson.id}
      lessonId={lesson.id}
      offlineLesson={{ id: lesson.id, title: lesson.title, course: courseTitle }}
      playerType={playerType}
      src={courseFileUrl(lesson.filePath)}
      poster={poster}
      initialTime={lessonProgress.completed ? 0 : lessonProgress.position || 0}
      autoPlay={true}
      onTimeUpdate={onTimeUpdate}
      onProgressSave={onSave}
      onEnded={onEnd}
      onComplete={onComplete}
      renderEndScreen={renderEndScreen}
      seekRequest={seekRequest}
      subtitles={subtitleTracks}
    />
  )
}

function NonVideoContent({ lesson }: { lesson: { type: string; filePath: string; title: string; duration: number | null } }) {
  return (
    <div className="flex flex-col items-center justify-center h-full bg-muted/50 rounded-lg">
      <div className="text-center p-8">
        {lesson.type === 'AUDIO' && (
          <audio
            src={courseFileUrl(lesson.filePath)}
            controls
            className="w-full max-w-2xl mb-4"
          />
        )}
        {['PDF', 'MARKDOWN', 'HTML', 'JSON', 'TEXT', 'TXT', 'VTT'].includes(lesson.type) && (
          <iframe
            src={courseFileUrl(lesson.filePath)}
            className="w-full h-[60vh] rounded border"
            title={lesson.title}
            sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads"
          />
        )}
        {lesson.type === 'IMAGE' && (
          <img
            src={courseFileUrl(lesson.filePath)}
            alt={lesson.title}
            className="max-w-full max-h-[70vh] rounded shadow-lg"
          />
        )}
        {lesson.type === 'OTHER' && (
          <div className="text-center">
            <p className="text-muted-foreground">This file type cannot be previewed inline.</p>
            <a
              href={courseFileUrl(lesson.filePath)}
              target="_blank"
              className="text-primary hover:underline mt-2 inline-block"
            >
              Open in new tab →
            </a>
          </div>
        )}
      </div>
    </div>
  )
}

function LessonHeader({ lesson, lessonProgress, prevLesson, nextLesson, course, currentIndex, totalLessons, onChangeCover }: {
  onChangeCover: () => void
  lesson: {
    id: string
    title: string
    slug: string
    type: string
    duration: number | null
    order: number
    module: { name: string; id: string; courseId?: string }
    progress?: { completed: boolean; position: number; lastWatched: string } | null
  }
  lessonProgress: { completed: boolean; position: number; lastWatched: string }
  prevLesson: { id: string; courseSlug: string } | null
  nextLesson: { id: string; courseSlug: string } | null
  course: { id: string; slug: string; name: string; modules: any[] }
  currentIndex: number
  totalLessons: number
}) {
  return (
    <div className="p-4 lg:p-6 border-t bg-card">
      <div className="max-w-3xl mx-auto">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-4">
          <div>
            <h2 className="text-xl font-semibold">{lesson.title}</h2>
            <div className="flex flex-wrap items-center gap-2 mt-1 text-sm text-muted-foreground">
              {lessonTypeIcons[lesson.type] || lessonTypeIcons.OTHER}
              <span className="capitalize">{lesson.type.toLowerCase()}</span>
              {lesson.duration && <span>• {formatDuration(lesson.duration)}</span>}
              <span>• Module: {lesson.module.name}</span>
              <span>• Lesson {currentIndex + 1} of {totalLessons}</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={onChangeCover}><ImagePlus className="h-4 w-4" />Lesson cover</Button>
            {prevLesson && (
              <Button asChild variant="outline" size="sm" className="hidden lg:inline-flex">
                <Link href={`/watch/${prevLesson.id}?course=${course.slug}`}><ChevronLeft className="h-4 w-4" />Previous</Link>
              </Button>
            )}
            {nextLesson && (
              <Button asChild variant="outline" size="sm" className="hidden lg:inline-flex">
                <Link href={`/watch/${nextLesson.id}?course=${course.slug}`}>Next<ChevronRight className="h-4 w-4" /></Link>
              </Button>
            )}
          </div>
        </div>
        
        {lessonProgress.position > 0 && lesson.duration != null && lesson.duration > 0 && (
          <div className="mb-4">
            <div className="flex justify-between text-sm text-muted-foreground mb-1">
              <span>{formatTime(lessonProgress.position)} / {formatTime(lesson.duration)}</span>
              <span>{Math.round(Math.min(100, (lessonProgress.position / lesson.duration) * 100))}%</span>
            </div>
            <Progress value={Math.min(100, (lessonProgress.position / lesson.duration) * 100)} className="h-2" />
          </div>
        )}
      </div>
    </div>
  )
}

export function WatchPageClient({ initialData }: WatchPageClientProps) {
  const router = useRouter()
  const [coverEditorOpen, setCoverEditorOpen] = useState(false)
  const [coverTime, setCoverTime] = useState(0)
  const { lesson, course, prevLesson, nextLesson, currentIndex, totalLessons, videoPlayer: playerType } = initialData
  const isVideo = lesson.type === 'VIDEO'
  const isQuiz = lesson.type === 'QUIZ'
  const isExercise = lesson.type === 'EXERCISE'
  const transcriptState = useLessonTranscript(lesson.id, isVideo || lesson.type === 'AUDIO')

  const [lessonProgress, setLessonProgress] = useState(lesson.progress || {
    completed: false,
    position: 0,
    lastWatched: new Date().toISOString(),
  })
  const [currentTime, setCurrentTime] = useState(lesson.progress?.position || 0)
  const [bookmarkSeekRequest, setBookmarkSeekRequest] = useState<{ time: number; nonce: number } | null>(null)
  const [savingCompletion, setSavingCompletion] = useState(false)
  const [completionSaveFailed, setCompletionSaveFailed] = useState(false)
  const completionSaveRef = React.useRef<Promise<void> | null>(null)
  const activeLessonIdRef = React.useRef(lesson.id)
  activeLessonIdRef.current = lesson.id

  const currentModule = course.modules.find(m => m.id === lesson.moduleId) || null
  const exerciseImportQuery = new URLSearchParams({ module: lesson.moduleId })
  if (!isLessonActivity(lesson.type)) exerciseImportQuery.set('lesson', lesson.id)
  const exerciseImportHref = `/course/${encodeURIComponent(course.slug)}/exercises/new?${exerciseImportQuery}`

  // Sync completion changes made through the course sidebar.
  useEffect(() => {
    setLessonProgress(lesson.progress || { completed: false, position: 0, lastWatched: new Date().toISOString() })
  }, [lesson.id, lesson.progress])

  useEffect(() => {
    completionSaveRef.current = null
    setSavingCompletion(false)
    setCompletionSaveFailed(false)
    setCurrentTime(lesson.progress?.completed ? 0 : lesson.progress?.position || 0)
    setBookmarkSeekRequest(null)
  }, [lesson.id])

  function onSave(position: number) {
    setLessonProgress(p => ({ ...p, position, lastWatched: new Date().toISOString() }))
    saveProgressFn(lesson.id, course.id, lesson.moduleId, position)
      .catch(e => console.error('Failed to save progress:', e))
  }

  function onComplete(position: number) {
    if (lessonProgress.completed || completionSaveRef.current) return

    setSavingCompletion(true)
    setCompletionSaveFailed(false)
    completionSaveRef.current = markCompleteFn(lesson.id, course.id, lesson.moduleId, position)
      .then(() => {
        if (activeLessonIdRef.current !== lesson.id) return
        setLessonProgress(p => ({ ...p, completed: true }))
        router.refresh()
      })
      .catch(e => {
        if (activeLessonIdRef.current !== lesson.id) return
        setCompletionSaveFailed(true)
        console.error('Failed to mark complete:', e)
      })
      .finally(() => {
        if (activeLessonIdRef.current !== lesson.id) return
        completionSaveRef.current = null
        setSavingCompletion(false)
      })
  }

  const handlePrevLesson = useCallback(() => {
    if (prevLesson) {
      window.location.href = `/watch/${prevLesson.id}?course=${course.slug}`
    }
  }, [prevLesson, course.slug])

  const handleNextLesson = useCallback(() => {
    if (nextLesson) {
      window.location.href = `/watch/${nextLesson.id}?course=${course.slug}`
    }
  }, [nextLesson, course.slug])

  const handleBookmarkJump = useCallback((time: number) => {
    setBookmarkSeekRequest({ time, nonce: Date.now() })
    setCurrentTime(time)
    // Clear the seek request after the video player processes it
    setTimeout(() => setBookmarkSeekRequest(null), 100)
  }, [])

  const videoPlayer = isVideo ? (
    <VideoContent
      courseTitle={getCourseDisplayName(course)}
      playerType={playerType}
      lesson={lesson}
      lessonProgress={lessonProgress}
      onSave={onSave}
      onComplete={onComplete}
      onEnd={onComplete}
      renderEndScreen={onReplay => (
        <LessonEndScreen
          title={lesson.title}
          courseSlug={course.slug}
          previousLessonId={prevLesson?.id}
          nextLessonId={nextLesson?.id}
          completed={lessonProgress.completed}
          saving={savingCompletion}
          saveFailed={completionSaveFailed}
          onReview={onReplay}
          onRetry={() => onComplete(currentTime)}
        />
      )}
      onTimeUpdate={setCurrentTime}
      seekRequest={bookmarkSeekRequest}
      poster={getLessonThumbnailUrl(lesson, course)}
      generatedTranscript={transcriptState.transcript}
    />
  ) : null

  const quizContent = isQuiz ? (
    lesson.quiz ? (
      <QuizPlayer
        quiz={lesson.quiz}
        lessonId={lesson.id}
        courseId={course.id}
        moduleId={lesson.moduleId}
      />
    ) : (
      <Card className="mx-auto w-full max-w-3xl border-border/60">
        <CardHeader>
          <CardTitle>Quiz unavailable</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          The quiz cache could not be loaded for this lesson yet.
          Use the course menu to rescan or regenerate the quiz.
        </CardContent>
      </Card>
    )
  ) : null

  const nonVideoContent = !isVideo && !isQuiz && !isExercise ? (
    <NonVideoContent lesson={lesson} />
  ) : null

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <CourseActions course={course} modules={course.modules} />

      <main className="flex-1 flex min-h-0 flex-col lg:flex-row overflow-hidden relative">
        {/* Main Video/Content Area */}
        <div className="flex-1 lg:w-3/4 min-w-0 min-h-0 flex flex-col relative">
          <div className="flex-1 min-h-0 relative">
            <div className={isVideo ? 'w-full relative' : isExercise ? 'w-full p-4 lg:p-6' : 'w-full aspect-video lg:aspect-auto lg:h-full relative p-4 lg:p-6'}>
              {videoPlayer}
              {quizContent}
              {isExercise && <ExercisePlayer key={lesson.id} lessonId={lesson.id} title={lesson.title} />}
              {nonVideoContent}
            </div>
          </div>
          
          {/* Lesson Header - Desktop */}
          <LessonHeader
            onChangeCover={() => { setCoverTime(currentTime); document.querySelector('video')?.pause(); setCoverEditorOpen(true) }}
            lesson={lesson}
            lessonProgress={lessonProgress}
            prevLesson={prevLesson}
            nextLesson={nextLesson}
            course={course}
            currentIndex={currentIndex}
            totalLessons={totalLessons}
          />
          
          <LessonMaterials key={lesson.id} contentPath={lesson.contentPath} resources={lesson.resources} />

          <LessonNotebook key={`notebook-${lesson.id}`} lessonId={lesson.id} courseSlug={course.slug} />

          {/* Mobile Navigation Buttons */}
          <div className="lg:hidden p-4 border-t bg-card flex justify-between">
            <Button 
              variant="outline" 
              onClick={handlePrevLesson}
              disabled={!prevLesson}
              className="gap-1"
            >
              <ChevronLeft className="h-4 w-4" />
              Previous
            </Button>
            <Button 
              variant="outline" 
              onClick={handleNextLesson}
              disabled={!nextLesson}
              className="gap-1"
            >
              Next
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Mobile Sidebar - Below Video on Mobile */}
        <div className="lg:hidden border-t bg-card">
          <div className="p-4 border-b">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg flex items-center gap-2">
                <BookOpen className="h-5 w-5" />
                Course Content
              </h3>
              <span className="text-sm text-muted-foreground">
                {course.stats.percentage}% complete
              </span>
            </div>
            <Progress value={course.stats.percentage} className="h-1.5" aria-label="Course progress" />
            <Link href={exerciseImportHref} className="mt-3 inline-block text-sm font-medium text-primary hover:underline">Create exercise from PDF</Link>
          </div>
          {isVideo && currentModule && (
            <div className="shrink-0 border-b border-primary/30 bg-primary/10 px-4 py-3">
              <p className="text-xs font-semibold uppercase text-primary">Now Playing</p>
              <p className="truncate text-sm font-medium">{currentModule.name}</p>
              <p className="truncate text-xs text-muted-foreground">{lesson.title}</p>
            </div>
          )}
          <div className="p-4 space-y-4 max-h-[50vh] overflow-y-auto custom-scrollbar">
            <ModuleAccordion
              courseId={course.id}
              modules={course.modules}
              currentLessonId={lesson.id}
              courseSlug={course.slug}
              courseName={getCourseDisplayName(course)}
              courseThumbnail={course.thumbnail}
            />
            {isVideo && (
              <LessonBookmarks
                lessonId={lesson.id}
                courseId={course.id}
                moduleId={lesson.moduleId}
                currentTime={currentTime}
                onJumpToTime={handleBookmarkJump}
                isVideo={isVideo}
              />
            )}
          </div>
        </div>

        {/* Sidebar - Desktop */}
        <aside className="hidden lg:flex lg:w-1/4 border-l bg-card flex-col h-[calc(100vh-4rem)] min-h-0 overscroll-y-contain">
          <div className="p-4 border-b shrink-0">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg flex items-center gap-2">
                <BookOpen className="h-5 w-5" />
                Course Content
              </h3>
              <span className="text-sm text-muted-foreground">
                {course.stats.percentage}% complete
              </span>
            </div>
            <Progress value={course.stats.percentage} className="h-1.5" aria-label="Course progress" />
            <Link href={exerciseImportHref} className="mt-3 inline-block text-sm font-medium text-primary hover:underline">Create exercise from PDF</Link>
          </div>
          {isVideo && currentModule && (
            <div className="shrink-0 border-b border-primary/30 bg-primary/10 px-4 py-3">
              <p className="text-xs font-semibold uppercase text-primary">Now Playing</p>
              <p className="truncate text-sm font-medium">{currentModule.name}</p>
              <p className="truncate text-xs text-muted-foreground">{lesson.title}</p>
            </div>
          )}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-4 custom-scrollbar space-y-4">
            <ModuleAccordion
              courseId={course.id}
              modules={course.modules}
              currentLessonId={lesson.id}
              courseSlug={course.slug}
              courseName={getCourseDisplayName(course)}
              courseThumbnail={course.thumbnail}
            />
            {isVideo && (
              <LessonBookmarks
                lessonId={lesson.id}
                courseId={course.id}
                moduleId={lesson.moduleId}
                currentTime={currentTime}
                onJumpToTime={handleBookmarkJump}
                isVideo={isVideo}
              />
            )}
          </div>
        </aside>
      </main>
      {(isVideo || lesson.type === 'AUDIO') && <LessonTranscript key={lesson.id} {...transcriptState} />}
      <CoverEditor key={lesson.id} course={course} lesson={lesson} initialTime={coverTime} open={coverEditorOpen} onOpenChange={setCoverEditorOpen} onSaved={() => router.refresh()} />
    </div>
  )
}
