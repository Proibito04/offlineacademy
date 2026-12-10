'use client'

import * as React from 'react'
import { CourseCard } from '@/components/CourseCard'
import { Header } from '@/components/Header'
import { Plus, Search, Play, CheckCircle, BarChart3, Zap, ChevronLeft, ChevronRight, ChevronUp, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import Link from 'next/link'
import { useCourses } from '@/lib/hooks/useCourses'
import { getCourseDisplayName } from '@/lib/course-display'
import { ContinueWatchingSection } from '@/components/ContinueWatchingCard'

export default function Dashboard() {
  const {
    courses,
    tags,
    loading,
    error,
    pagination,
    search,
    setSearch,
    filter,
    setFilter,
    sortBy,
    sortOrder,
    setSortBy,
    setSortOrder,
    nextPage,
    prevPage,
    changeLimit,
    goToPage,
    refetch,
    toggleSortOrder,
  } = useCourses({ initialLimit: 12 })

  const [continueWatching, setContinueWatching] = React.useState<any[]>([])
  const [completedCourses, setCompletedCourses] = React.useState<any[]>([])
  const [cwLoading, setCwLoading] = React.useState(true)
  const [ccLoading, setCcLoading] = React.useState(true)
  const categoryTags = React.useMemo(
    () => tags.filter((tag: any) => tag.name.startsWith('category:')),
    [tags]
  )
  const plainTags = React.useMemo(
    () => tags.filter((tag: any) => !tag.name.startsWith('category:')),
    [tags]
  )

  React.useEffect(() => {
    const fetchContinueWatching = async () => {
      try {
        const res = await fetch('/api/progress?type=continue')
        const data = await res.json()
        setContinueWatching(data.items || data)
      } catch (e) {
        console.error('Failed to fetch continue watching:', e)
      } finally {
        setCwLoading(false)
      }
    }

    const fetchCompletedCourses = async () => {
      try {
        const res = await fetch('/api/progress?type=completed')
        const data = await res.json()
        setCompletedCourses(data.items || data)
      } catch (e) {
        console.error('Failed to fetch completed courses:', e)
      } finally {
        setCcLoading(false)
      }
    }

    fetchContinueWatching()
    fetchCompletedCourses()
  }, [])

  return (
    <div className="min-h-screen bg-background">
      <Header showSearchFilter={false} showScanButtons={true} />

      {/* Stats Bar */}
      <div className="border-b border-border">
        <div className="container mx-auto px-4 py-3">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            {/* Search/Filter bar */}
            <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:flex-1 sm:flex-nowrap sm:max-w-lg">
              <div className="relative min-w-32 flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  type="search"
                  aria-label="Search courses"
                  placeholder="Search courses..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-10"
                />
              </div>
              <Select value={filter} onValueChange={setFilter}>
                <SelectTrigger className="w-[160px]" aria-label="Filter courses">
                  <SelectValue placeholder="All Courses" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Courses</SelectItem>
                  <SelectItem value="favorites">Pinned Favorites</SelectItem>
                  <SelectItem value="in-progress">In Progress</SelectItem>
                  <SelectItem value="completed">Completed</SelectItem>
                  <SelectItem value="not-started">Not Started</SelectItem>
                  {categoryTags.length > 0 && (
                    <>
                      {categoryTags.map((tag: any) => (
                        <SelectItem key={tag.id} value={`tag:${tag.id}`}>
                          Category: {tag.name.replace(/^category:/, '')}
                        </SelectItem>
                      ))}
                    </>
                  )}
                  {plainTags.length > 0 && (
                    <>
                      {plainTags.map((tag: any) => (
                        <SelectItem key={tag.id} value={`tag:${tag.id}`}>
                          Tag: {tag.name}
                        </SelectItem>
                      ))}
                    </>
                  )}
                </SelectContent>
              </Select>
            </div>

            {/* Sort dropdown */}
            <div className="flex items-center gap-2">
              <Select value={sortBy} onValueChange={setSortBy}>
                <SelectTrigger className="w-[180px]" aria-label="Sort courses">
                  <SelectValue placeholder="Sort" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="updatedAt">Recently Updated</SelectItem>
                  <SelectItem value="name">Name A-Z</SelectItem>
                  <SelectItem value="progress">Progress</SelectItem>
                </SelectContent>
              </Select>
              <Button
                variant="ghost"
                size="icon"
                onClick={toggleSortOrder}
                aria-label="Sort"
              >
                {sortOrder === 'asc' ? (
                  <ChevronUp className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </Button>
            </div>

            {/* Stats */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground sm:ml-auto">
              <div className="flex items-center gap-1.5">
                <BarChart3 className="h-4 w-4" />
                <span>{pagination.total} courses</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Zap className="h-4 w-4" />
                <span>{courses.reduce((sum, c) => sum + c._count.lessons, 0)} lessons</span>
              </div>
              <div className="flex items-center gap-1.5">
                <CheckCircle className="h-4 w-4" />
                <span className="text-primary">{courses.filter(c => c.progress.percentage === 100 && c._count.lessons > 0).length} completed</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Play className="h-4 w-4" />
                <span className="text-muted-foreground">{courses.filter(c => c.progress.percentage > 0 && c.progress.percentage < 100).length} in progress</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <main className="container mx-auto px-4 py-6">
        {error && (
          <div className="mb-6 p-4 bg-destructive/10 border border-destructive/20 rounded-lg text-destructive flex items-center justify-between">
            <span>{error}</span>
            <Button variant="ghost" size="sm" onClick={() => refetch()}>
              Retry
            </Button>
          </div>
        )}

        {!cwLoading && search.trim() === '' && (
          <ContinueWatchingSection items={continueWatching.map(item => ({
            ...item,
            course: courses.find(course => course.slug === item.course.slug) || item.course,
          }))} />
        )}

        {/* Completed Courses */}
        {!ccLoading && completedCourses.length > 0 && (
          <section className="mb-8" aria-labelledby="completed-heading">
            <div className="flex items-center justify-between mb-4">
              <h2 id="completed-heading" className="text-lg font-semibold">
                Completed Courses
              </h2>
            </div>
            <ScrollArea type="always" className="h-auto">
              <div className="flex flex-wrap gap-3">
                {completedCourses.map((course) => {
                  const courseTitle = getCourseDisplayName(course)
                  return (
                    <Link key={course.id} href={'/course/' + course.slug} className="group">
                      <Card className="transition-colors hover:bg-muted">
                        <CardContent className="py-3 px-4">
                          <div className="flex items-center gap-2">
                            <CheckCircle className="h-5 w-5 text-primary flex-shrink-0" />
                            <span className="font-medium text-sm truncate max-w-[200px]">{courseTitle}</span>
                            <span className="ml-auto text-xs text-primary font-medium">100%</span>
                          </div>
                        </CardContent>
                      </Card>
                    </Link>
                  )
                })}
              </div>
            </ScrollArea>
          </section>
        )}

        {/* Your Library */}
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold">
            Your Library
          </h2>
          <div className="flex items-center gap-2">
            <Select value={String(pagination.limit)} onValueChange={(e: string) => changeLimit(parseInt(e))}>
              <SelectTrigger className="w-[140px]" aria-label="Courses per page">
                <SelectValue placeholder={`${pagination.limit} per page`} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="10">10 per page</SelectItem>
                <SelectItem value="12">12 per page</SelectItem>
                <SelectItem value="20">20 per page</SelectItem>
                <SelectItem value="50">50 per page</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {courses.length === 0 ? (
          <div className="flex min-h-64 flex-col items-start justify-center gap-3 py-8" role="status">
            {loading ? <p className="text-sm text-muted-foreground">Loading courses…</p> : (
              <>
                <h3 className="text-lg font-semibold">{search || filter !== 'all' ? 'No matching courses' : 'No courses found'}</h3>
                <p className="max-w-md text-sm text-muted-foreground">
                  {search || filter !== 'all' ? 'Try another search or clear your filters.' : 'Add course folders to your configured directory, then scan to populate your library.'}
                </p>
                {search || filter !== 'all' ? (
                  <Button variant="outline" onClick={() => { setSearch(''); setFilter('all') }}>Clear filters</Button>
                ) : (
                  <Button asChild><Link href="/scan"><Plus className="h-4 w-4" />Scan for Courses</Link></Button>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 pb-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-busy={loading}>
            {courses.map(course => <CourseCard key={course.id} course={course} onChanged={refetch} />)}
          </div>
        )}

        {pagination.totalPages > 1 && (
          <div className="flex items-center justify-center gap-2 mt-8">
            <Button
              variant="ghost"
              size="icon"
              onClick={prevPage}
              disabled={!pagination.hasPrev}
              className="disabled:opacity-50 disabled:cursor-not-allowed"
              aria-label="Previous page"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <div className="flex items-center gap-1">
              {(() => {
                const pages = Array.from({ length: Math.min(5, pagination.totalPages) }, (_, i) => {
                  let pageNum
                  if (pagination.totalPages <= 5) {
                    pageNum = i + 1
                  } else if (pagination.page <= 3) {
                    pageNum = i + 1
                  } else if (pagination.page >= pagination.totalPages - 2) {
                    pageNum = pagination.totalPages - 4 + i
                  } else {
                    pageNum = pagination.page - 2 + i
                  }
                  return (
                    <Button
                      key={pageNum}
                      variant={pageNum === pagination.page ? 'default' : 'ghost'}
                      size="icon"
                      onClick={() => goToPage(pageNum)}
                      className="h-8 w-8"
                    >
                      {pageNum}
                    </Button>
                  )
                })
                return pages
              })()}
            </div>
            <Button
              variant="ghost"
              size="icon"
              onClick={nextPage}
              disabled={!pagination.hasNext}
              className="disabled:opacity-50 disabled:cursor-not-allowed"
              aria-label="Next page"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        )}
        <div className="text-center text-sm text-muted-foreground mt-4">
          Page {pagination.page} of {Math.max(1, pagination.totalPages)} — {pagination.total} courses total
        </div>
      </main>
    </div>
  )
}
