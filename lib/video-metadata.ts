import type { Prisma } from '@prisma/client'
import { getCoursesRootPath } from '@/lib/course-settings'
import { prisma } from '@/lib/prisma'
import { probeMediaDuration, resolveMediaPath } from '@/lib/transcription'

export interface VideoMetadataProgress {
  lessonId: string
  filePath: string
  status: 'updated' | 'unchanged' | 'failed'
  duration?: number
  error?: string
}

export interface VideoMetadataResult {
  videosScanned: number
  videosUpdated: number
  errors: string[]
}

/** Probe without a shell or an unbounded wait, and store whole positive seconds. */
export async function extractVideoDuration(filePath: string): Promise<number> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(new Error('Video metadata extraction timed out.')), 30_000)
  try {
    const seconds = await probeMediaDuration(filePath, controller.signal)
    const duration = Math.max(1, Math.round(seconds))
    if (duration > 2_147_483_647) throw new Error('Video duration exceeds the supported range.')
    return duration
  } finally {
    clearTimeout(timeout)
  }
}

/** Repair saved lessons without rediscovering courses or changing learning history. */
export async function scanVideoMetadata(options: {
  refresh?: boolean
  onProgress?: (event: VideoMetadataProgress) => void
} = {}): Promise<VideoMetadataResult> {
  const result: VideoMetadataResult = { videosScanned: 0, videosUpdated: 0, errors: [] }
  const coursesRoot = await getCoursesRootPath()
  let afterId: string | undefined

  while (true) {
    const where: Prisma.LessonWhereInput = {
      type: 'VIDEO',
      ...(afterId ? { id: { gt: afterId } } : {}),
      ...(!options.refresh ? { OR: [{ duration: null }, { duration: { lte: 0 } }] } : {}),
    }
    const lessons = await prisma.lesson.findMany({
      where, select: { id: true, filePath: true, duration: true },
      orderBy: { id: 'asc' }, take: 100,
    })
    if (!lessons.length) break
    afterId = lessons[lessons.length - 1].id

    for (const lesson of lessons) {
      result.videosScanned++
      let event: VideoMetadataProgress
      try {
        const filePath = await resolveMediaPath(coursesRoot, lesson.filePath)
        const duration = await extractVideoDuration(filePath)
        // A concurrently replaced or repaired lesson must retain its newer state.
        const updated = duration === lesson.duration ? 0 : (await prisma.lesson.updateMany({
          where: { id: lesson.id, type: 'VIDEO', filePath: lesson.filePath, duration: lesson.duration },
          data: { duration },
        })).count
        result.videosUpdated += updated
        event = { lessonId: lesson.id, filePath: lesson.filePath, status: updated ? 'updated' : 'unchanged', duration }
      } catch (error) {
        const message = `Could not read video duration for ${lesson.filePath}: ${error instanceof Error ? error.message : String(error)}`
        result.errors.push(message)
        event = { lessonId: lesson.id, filePath: lesson.filePath, status: 'failed', error: message }
      }
      options.onProgress?.(event)
    }
  }

  return result
}
