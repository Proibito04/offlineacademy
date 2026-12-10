import { notFound } from 'next/navigation'
import { Header } from '@/components/Header'
import { WorksheetImport } from '@/components/WorksheetImport'
import { courseImportWorkspace } from '@/lib/exercise-imports'
import { CourseLessonError } from '@/lib/course-lessons'

export const dynamic = 'force-dynamic'
export default async function WorksheetImportPage({ params, searchParams }: {
  params: Promise<{ slug: string }>, searchParams: Promise<{ module?: string; lesson?: string }>
}) {
  const { slug } = await params
  const data = await courseImportWorkspace(slug).catch(error => {
    if (error instanceof CourseLessonError && error.status === 404) notFound()
    throw error
  })
  const { module, lesson } = await searchParams
  return <div className="min-h-screen bg-background">
    <Header showSearchFilter={false} showBackButton backHref={'/course/' + encodeURIComponent(slug)} backLabel="Course" />
    <WorksheetImport key={slug} data={data} initialModule={module} initialParent={lesson} />
  </div>
}
