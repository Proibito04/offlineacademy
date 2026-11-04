interface CourseLesson {
  id: string
  progress?: {
    completed: boolean
    lastWatched: Date | string | null
  } | null
}

/** Lessons must be in course order (module order, then lesson order). */
export function getCourseEntryLesson<T extends CourseLesson>(lessons: T[]): T | null {
  const unfinished = lessons.filter(lesson => !lesson.progress?.completed)
  const latest = unfinished.reduce<T | null>((current, lesson) => {
    const watched = lesson.progress?.lastWatched
    if (!watched) return current
    const currentWatched = current?.progress?.lastWatched
    return !currentWatched || new Date(watched).getTime() > new Date(currentWatched).getTime()
      ? lesson
      : current
  }, null)

  return latest ?? unfinished[0] ?? lessons[0] ?? null
}
