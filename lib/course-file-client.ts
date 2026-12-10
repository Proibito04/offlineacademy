import { courseFilesEndpoint, MAX_COURSE_FILE_BYTES, type CourseFileEntry } from '@/lib/course-file-types'

export async function fileApi<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...options })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new Error(data?.error || 'Could not load or update files. Please try again.')
  return data as T
}

export function uploadFile(slug: string, file: File, lessonId?: string) {
  if (!file.size) throw new Error('Choose a non-empty file.')
  if (file.size > MAX_COURSE_FILE_BYTES) throw new Error('Choose a file that is 20 MB or smaller.')
  const form = new FormData()
  form.append('file', file)
  if (lessonId) form.append('lessonId', lessonId)
  return fileApi<{ file: CourseFileEntry }>(courseFilesEndpoint(slug), { method: 'POST', body: form })
}
