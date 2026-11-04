async function saveProgress(lessonId: string, courseId: string, moduleId: string, position: number, completed?: boolean) {
  const response = await fetch('/api/progress', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    keepalive: true,
    body: JSON.stringify({
      lessonId,
      courseId,
      moduleId,
      position,
      completed,
    })
  })

  if (!response.ok) {
    throw new Error('Failed to save progress')
  }

  return response
}

export function saveProgressFn(lessonId: string, courseId: string, moduleId: string, position: number) {
  return saveProgress(lessonId, courseId, moduleId, position)
}

export function markCompleteFn(lessonId: string, courseId: string, moduleId: string, position: number) {
  return saveProgress(lessonId, courseId, moduleId, position, true)
}
