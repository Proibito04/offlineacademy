import { notFound } from 'next/navigation'
import { prisma } from '@/lib/prisma'
import { WatchPageClient } from './WatchPageClient'
import { ensureLessonQuizCache } from '@/lib/quiz'
import { getVideoPlayerType } from '@/lib/video-player-settings'
import { groupCourseLessons } from '@/lib/course-lesson-groups'

export const dynamic = 'force-dynamic'

interface WatchPageProps {
  params: Promise<{ lessonId: string }>
  searchParams: Promise<{ course?: string }>
}

export default async function WatchPage({ params, searchParams }: WatchPageProps) {
  const { lessonId } = await params
  const { course: courseSlug } = await searchParams

  try {
    // Find the lesson with its module
    const lesson = await prisma.lesson.findUnique({
      where: { id: lessonId },
      include: { 
        module: true,
        resources: { orderBy: { order: 'asc' } },
        progress: {
          where: { userId: 'local-user' },
        },
        subtitles: {
          orderBy: [
            { isDefault: 'desc' },
            { label: 'asc' },
          ],
        },
      },
    })

    if (!lesson) {
      notFound()
    }

    // Fetch the course
    const course = await prisma.course.findUnique({
      where: { id: lesson.module.courseId },
    })

    if (!course) {
      notFound()
    }

    const [quizSourceSetting, videoPlayerSetting] = await Promise.all([
      prisma.setting.findUnique({ where: { key: 'quizApiSource' } }),
      prisma.setting.findUnique({ where: { key: 'videoPlayer' } }),
    ])
    const quizSource = quizSourceSetting?.value === 'the-trivia-api'
      ? 'the-trivia-api'
      : 'quizapi'
    const quizCacheResult = lesson.type === 'QUIZ'
      ? await ensureLessonQuizCache({ ...lesson, module: { ...lesson.module, course } }, { source: quizSource })
      : null

    // Fetch modules with lessons and progress
    const modules = await prisma.module.findMany({
      where: { courseId: course.id },
      orderBy: [{ order: 'asc' }, { id: 'asc' }],
      include: {
        lessons: {
          orderBy: [{ order: 'asc' }, { id: 'asc' }],
          include: {
            progress: {
              where: { userId: 'local-user' },
            },
          },
        },
      },
    })

    // Fetch course-level progress
    const courseProgress = await prisma.progress.findFirst({
      where: { userId: 'local-user', courseId: course.id, lessonId: null, moduleId: null },
    })

    // Calculate all lessons
    const allLessons = groupCourseLessons(modules).flatMap(module =>
      module.lessonGroups.flatMap(({ lesson, activities }) => [lesson, ...activities])
    )
    const currentIndex = allLessons.findIndex(l => l.id === lessonId)
    const prevLesson = currentIndex > 0 
      ? { id: allLessons[currentIndex - 1].id, courseSlug: course.slug }
      : null
    const nextLesson = currentIndex < allLessons.length - 1
      ? { id: allLessons[currentIndex + 1].id, courseSlug: course.slug }
      : null

    const totalLessons = allLessons.length
    const completedLessons = allLessons.filter(l => l.progress[0]?.completed).length
    const percentage = totalLessons > 0 ? Math.round((completedLessons / totalLessons) * 100) : 0

    // Build response data
    const data = {
      videoPlayer: getVideoPlayerType(videoPlayerSetting?.value),
      lesson: {
        ...lesson,
        progress: lesson.progress[0] ? {
          completed: lesson.progress[0].completed,
          position: lesson.progress[0].position,
          lastWatched: lesson.progress[0].lastWatched.toISOString(),
        } : null,
        quiz: quizCacheResult?.quiz || null,
      },
      course: {
        ...course,
        progress: courseProgress ? {
          ...courseProgress,
          lastWatched: courseProgress.lastWatched.toISOString(),
        } : null,
        modules: modules.map(m => ({
          ...m,
          lessons: m.lessons.map(l => ({
            ...l,
            progress: l.progress[0] ? {
              completed: l.progress[0].completed,
              position: l.progress[0].position,
              lastWatched: l.progress[0].lastWatched.toISOString(),
            } : null,
          })),
        })),
        stats: {
          totalLessons,
          completedLessons,
          percentage,
        },
      },
      prevLesson,
      nextLesson,
      currentIndex,
      totalLessons: allLessons.length,
    }

    return <WatchPageClient initialData={data} />
  } catch (error) {
    console.error('WatchPage error:', error)
    notFound()
  }
}
