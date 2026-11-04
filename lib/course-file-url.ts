// Encode each path segment: lesson names commonly contain #, %, accents and spaces.
export function courseFileUrl(path: string) {
  return '/api/files/' + path.split('/').map(encodeURIComponent).join('/')
}

// Imported lesson thumbnails may be file paths; saved covers are already API URLs.
export function lessonThumbnailUrl(path?: string | null) {
  if (!path) return null
  if (path.startsWith('/') || /^https?:\/\//i.test(path) || path.startsWith('data:image/')) return path
  return courseFileUrl(path)
}
