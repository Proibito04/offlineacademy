import { notFound } from 'next/navigation'
import { CourseLessonError, getCourseLessons } from '@/lib/course-lessons'
import { CourseSettingsClient } from './CourseSettingsClient'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Course settings' }

export default async function CourseSettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const data = await getCourseLessons(slug).catch(error => {
    if (error instanceof CourseLessonError && error.status === 404) notFound()
    throw error
  })
  return <CourseSettingsClient initialData={data} />
}
