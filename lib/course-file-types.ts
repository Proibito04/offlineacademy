export const MAX_COURSE_FILE_BYTES = 20 * 1024 * 1024
export const COURSE_FILE_ACCEPT = '.pdf,.doc,.docx,.ppt,.pptx,.txt,.png,.jpg,.jpeg,.gif,.webp'

export interface CourseFileMetadata {
  id: string
  title: string
  mimeType: string
  size: number
}

export interface CourseFileEntry extends CourseFileMetadata {
  links: { lessonId: string }[]
}

export function canPreviewCourseFile(mimeType: string) {
  return mimeType === 'application/pdf' || mimeType.startsWith('image/')
}

export function courseFilesEndpoint(slug: string) {
  return `/api/courses/${encodeURIComponent(slug)}/files`
}

export function courseFileEndpoint(slug: string, fileId: string) {
  return `${courseFilesEndpoint(slug)}/${encodeURIComponent(fileId)}`
}

export function courseFileLessonEndpoint(slug: string, fileId: string, lessonId: string) {
  return `${courseFileEndpoint(slug, fileId)}/lessons/${encodeURIComponent(lessonId)}`
}
