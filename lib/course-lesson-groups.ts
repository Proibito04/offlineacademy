const activityTypes = ['EXERCISE', 'QUIZ']

export function isLessonActivity(type: string) {
  return activityTypes.includes(type)
}

type CourseLesson = { id: string; type: string; parentLessonId: string | null }

export function groupCourseLessons<Lesson extends CourseLesson, Module>(modules: (Module & { lessons: Lesson[] })[]) {
  const lessons = modules.flatMap(module => module.lessons)
  const parentIds = new Set(lessons.filter(lesson => !isLessonActivity(lesson.type)).map(lesson => lesson.id))
  const activitiesByParent = new Map<string, Lesson[]>()
  const linkedIds = new Set<string>()

  for (const lesson of lessons) {
    const parentId = lesson.parentLessonId
    if (!parentId || !parentIds.has(parentId) || !isLessonActivity(lesson.type)) continue
    const activities = activitiesByParent.get(parentId) ?? []
    activities.push(lesson)
    activitiesByParent.set(parentId, activities)
    linkedIds.add(lesson.id)
  }

  return modules.map(module => ({
    ...module,
    lessonGroups: module.lessons
      .filter(lesson => !linkedIds.has(lesson.id))
      .map(lesson => ({ lesson, activities: activitiesByParent.get(lesson.id) ?? [] })),
  }))
}
