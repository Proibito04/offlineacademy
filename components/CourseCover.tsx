'use client'

import * as React from 'react'
import { generateCourseCoverDataUrl } from '@/lib/course-cover'
import { cn } from '@/lib/utils'

export function CourseCover({ title, thumbnail, className }: {
  title: string
  thumbnail?: string | null
  className?: string
}) {
  const [failedSource, setFailedSource] = React.useState<string | null>(null)
  const fallback = React.useMemo(() => generateCourseCoverDataUrl(title), [title])
  const source = thumbnail && thumbnail !== failedSource ? thumbnail : fallback

  return (
    <img
      src={source}
      alt={`${title} course cover`}
      width={1280}
      height={720}
      loading="lazy"
      decoding="async"
      className={cn('h-full w-full object-cover', className)}
      onError={() => { if (thumbnail) setFailedSource(thumbnail) }}
    />
  )
}
