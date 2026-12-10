'use client'

import Link from 'next/link'
import { Clock, Play } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { formatTime } from '@/lib/utils'
import { getCourseDisplayName } from '@/lib/course-display'
import { LessonCover } from '@/components/LessonCover'

interface ContinueWatchingCardProps {
  item: {
    lesson: {
      id: string
      title: string
      type: string
      order?: number
      duration: number | null
      thumbnail: string | null
    }
    progress: { position: number; lastWatched: string }
    course: {
      name: string
      displayName?: string | null
      slug: string
      thumbnail?: string | null
    }
    module: { name: string }
  }
}

export function ContinueWatchingCard({ item }: ContinueWatchingCardProps) {
  const { lesson, progress, course } = item
  const percentage = lesson.duration
    ? Math.min(100, ((progress.position || 0) / lesson.duration) * 100)
    : 0

  return (
    <Link
      href={`/watch/${lesson.id}?course=${course.slug}`}
      aria-label={`Resume ${lesson.title}`}
      className="group block w-full shrink-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:w-80"
    >
      <Card className="h-full overflow-hidden transition-colors group-hover:border-input">
        <div className="relative aspect-video overflow-hidden bg-muted">
          <LessonCover lesson={lesson} course={course} />
          <div aria-hidden="true" className="absolute inset-0 flex items-center justify-center bg-black/30 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/75 text-white">
              <Play className="ml-0.5 h-6 w-6" />
            </span>
          </div>
        </div>
        <CardContent className="p-4">
          <p className="mb-1 truncate text-xs text-muted-foreground">{getCourseDisplayName(course)}</p>
          <h3 className="mb-3 line-clamp-1 text-sm font-medium">{lesson.title}</h3>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="flex shrink-0 items-center gap-1">
              <Clock className="h-3 w-3" />
              {lesson.duration
                ? `${formatTime(progress.position || 0)} / ${formatTime(lesson.duration)}`
                : formatTime(progress.position || 0)}
            </span>
            {Boolean(lesson.duration) && <Progress value={percentage} className="h-1.5 flex-1" aria-label="Lesson progress" />}
          </div>
        </CardContent>
      </Card>
    </Link>
  )
}

export function ContinueWatchingSection({ items }: { items: ContinueWatchingCardProps['item'][] }) {
  if (items.length === 0) return null

  return (
    <section className="mb-8" aria-labelledby="continue-watching-heading">
      <h2 id="continue-watching-heading" className="mb-4 text-lg font-semibold">Continue Watching</h2>
      <div className="flex gap-4 overflow-x-auto pb-2">
        {items.map(item => <ContinueWatchingCard key={item.lesson.id} item={item} />)}
      </div>
    </section>
  )
}
