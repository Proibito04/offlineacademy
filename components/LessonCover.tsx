'use client'

import * as React from 'react'
import { cn } from '@/lib/utils'
import {
  defaultLessonThumbnailUrl, fallbackLessonThumbnail, getLessonThumbnailUrl,
  lessonNumber, type ThumbnailCourse, type ThumbnailLesson,
} from '@/lib/lesson-thumbnail'

export function LessonCover({ lesson, course, className }: {
  lesson: ThumbnailLesson
  course: ThumbnailCourse
  className?: string
}) {
  const [failedSources, setFailedSources] = React.useState<string[]>([])
  const fallback = React.useMemo(() => fallbackLessonThumbnail(lesson, course), [lesson.order, lesson.type, course.name, course.displayName])
  const source = [getLessonThumbnailUrl(lesson, course), defaultLessonThumbnailUrl(lesson, course), fallback]
    .find(url => !failedSources.includes(url)) || fallback

  return <img src={source} alt={`${lesson.title || 'Lesson'} · ${lessonNumber(lesson.order)} lesson cover`}
    width={1280} height={720} loading="lazy" decoding="async" className={cn('h-full w-full object-cover', className)}
    onError={() => { if (source !== fallback) setFailedSources(current => [...current, source]) }} />
}
