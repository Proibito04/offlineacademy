import { notFound } from 'next/navigation'
import { CourseActions } from '../CourseActions'
import { CourseFilesClient } from './CourseFilesClient'
import { getCourseDisplayName } from '@/lib/course-display'
import { listCourseFiles, requireCourseForFiles } from '@/lib/course-files'
import { LessonMaterialError } from '@/lib/lesson-personal-materials'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Course Files' }

export default async function CourseFilesPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const course = await requireCourseForFiles(slug).catch(error => {
    if (error instanceof LessonMaterialError && error.status === 404) notFound()
    throw error
  })
  const [files, modules] = await Promise.all([
    listCourseFiles(course.id),
    prisma.module.findMany({
      where: { courseId: course.id },
      orderBy: [{ order: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        lessons: { orderBy: [{ order: 'asc' }, { id: 'asc' }], select: { id: true, title: true } },
      },
    }),
  ])
  return (
    <div className="min-h-screen bg-background">
      <CourseActions course={course} modules={modules} />
      <CourseFilesClient courseSlug={course.slug} courseTitle={getCourseDisplayName(course)} modules={modules} initialFiles={files} />
    </div>
  )
}
