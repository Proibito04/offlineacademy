'use client'

import { useEffect, useRef } from 'react'
import Link from 'next/link'
import { CheckCircle2, ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'

interface LessonEndScreenProps {
  title: string
  courseSlug: string
  previousLessonId?: string
  nextLessonId?: string
  completed: boolean
  saving: boolean
  saveFailed: boolean
  onReview: () => void
  onRetry: () => void
}

export function LessonEndScreen({ title, courseSlug, previousLessonId, nextLessonId, completed, saving, saveFailed, onReview, onRetry }: LessonEndScreenProps) {
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true })
  }, [])

  return (
    <section aria-label="Lesson finished" className="absolute inset-0 z-30 flex flex-col overflow-y-auto bg-background/95 p-3 text-foreground sm:p-6">
      <div className="m-auto w-full max-w-lg space-y-3 text-center sm:space-y-5">
        <div>
          <p className="mb-1 flex items-center justify-center gap-2 text-xs font-medium text-primary sm:text-sm">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            {completed ? 'Lesson complete' : 'Video finished'}
          </p>
          <h2 ref={headingRef} tabIndex={-1} className="line-clamp-2 text-lg font-semibold outline-none sm:text-2xl">{title}</h2>
        </div>
        <div className="space-y-2">
          {nextLessonId ? (
            <Button asChild className="w-full">
              <Link href={`/watch/${nextLessonId}?course=${courseSlug}`}>
                Go to next lesson <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </Button>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">You've reached the last lesson.</p>
              <Button asChild className="w-full">
                <Link href="/">Back to library <ChevronRight className="h-4 w-4" aria-hidden="true" /></Link>
              </Button>
            </>
          )}
          <div className="flex flex-wrap justify-center gap-2">
            <Button type="button" variant="outline" onClick={onReview} className="flex-1">
              <RotateCcw className="h-4 w-4" aria-hidden="true" /> Review lesson
            </Button>
            {previousLessonId && (
              <Button asChild variant="outline" className="flex-1">
                <Link href={`/watch/${previousLessonId}?course=${courseSlug}`}>
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Previous lesson
                </Link>
              </Button>
            )}
          </div>
        </div>
        {saving && <p role="status" className="text-xs text-muted-foreground">Saving progress…</p>}
        {saveFailed && (
          <div role="alert" className="text-sm">
            <p>Couldn't save lesson completion.</p>
            <Button type="button" variant="link" onClick={onRetry}>Retry saving</Button>
          </div>
        )}
      </div>
    </section>
  )
}
