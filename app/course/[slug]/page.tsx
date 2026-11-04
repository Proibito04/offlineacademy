import { notFound, redirect } from 'next/navigation'
import { CourseActions } from './CourseActions'
import { Card, CardContent } from '@/components/ui/card'
import { BookOpen } from 'lucide-react'
import { getCourseEntryLesson } from '@/lib/course-entry'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

interface CoursePageProps {
  params: Promise<{ slug: string }>
}

export default async function CoursePage({ params }: CoursePageProps) {
  const { slug } = await params
  const course = await prisma.course.findFirst({
    where: { slug, hidden: false },
    include: {
      modules: {
        orderBy: { order: 'asc' },
        include: {
          lessons: {
            orderBy: { order: 'asc' },
            select: {
              id: true,
              progress: {
                where: { userId: 'local-user' },
                take: 1,
                select: { completed: true, lastWatched: true },
              },
            },
          },
        },
      },
    },
  })

  if (!course) notFound()

  const lessons = course.modules.flatMap(module => module.lessons.map(lesson => ({
    id: lesson.id,
    progress: lesson.progress[0] ?? null,
  })))
  const lesson = getCourseEntryLesson(lessons)

  if (lesson) {
    redirect(`/watch/${lesson.id}?course=${encodeURIComponent(course.slug)}`)
  }

  return (
    <div className="min-h-screen bg-background">
      <CourseActions course={course} modules={course.modules} />
      <main className="container mx-auto px-4 py-12">
        <Card>
          <CardContent className="space-y-3 py-12 text-center">
            <BookOpen className="mx-auto h-10 w-10 text-muted-foreground" />
            <h2 className="text-xl font-semibold">No lessons yet</h2>
            <p className="text-muted-foreground">Add course files, then use Rescan in the course menu to find your lessons.</p>
          </CardContent>
        </Card>
      </main>
    </div>
  )
}
