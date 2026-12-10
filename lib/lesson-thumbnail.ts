import { generateCourseCoverDataUrl } from '@/lib/course-cover'
import { getCourseDisplayName } from '@/lib/course-display'
import { lessonThumbnailUrl } from '@/lib/course-file-url'

export type ThumbnailLesson = { id: string; title?: string; order?: number; type?: string; thumbnail?: string | null }
export type ThumbnailCourse = { name: string; displayName?: string | null; thumbnail?: string | null }

export function lessonNumber(order = 0) {
  return String(Math.max(0, Math.floor(Number.isFinite(order) ? order : 0)) + 1).padStart(2, '0')
}

const SYMBOLS: Record<string, { label: string; paths: string }> = {
  VIDEO: { label: 'Video', paths: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m10 8 6 4-6 4z" fill="white" stroke="none"/>' },
  AUDIO: { label: 'Audio', paths: '<path d="M9 18V5l12-2v13M9 8l12-2"/><ellipse cx="6" cy="18" rx="3" ry="3"/><ellipse cx="18" cy="16" rx="3" ry="3"/>' },
  PDF: { label: 'Document', paths: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h6"/>' },
  HTML: { label: 'Reading', paths: '<path d="M12 5v16M12 5C8 2 4 3 2 4v15c4-2 7-1 10 2 3-3 6-4 10-2V4c-2-1-6-2-10 1z"/>' },
  IMAGE: { label: 'Image', paths: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>' },
  EXERCISE: { label: 'Exercise', paths: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="m7 9 1 1 2-3m2 2h5m-10 6 1 1 2-3m2 2h5"/>' },
  QUIZ: { label: 'Quiz', paths: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M9 8a3 3 0 0 1 6 1c0 2-3 2-3 4M12 17h.01"/>' },
}

function presentation(type: string) {
  if (['MARKDOWN', 'TEXT', 'TXT', 'JSON', 'VTT'].includes(type)) return SYMBOLS.HTML
  return Object.hasOwn(SYMBOLS, type) ? SYMBOLS[type] : SYMBOLS.PDF
}

function escapeXml(value: string) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[char]!))
}

export function generateLessonThumbnailSvg({ courseTitle, order = 0, type = 'VIDEO', background }: {
  courseTitle: string
  order?: number
  type?: string
  background: string
}) {
  const number = lessonNumber(order)
  const symbol = presentation(type)
  const fontSize = number.length > 2 ? 242 : 310
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
    <title>${escapeXml(courseTitle)} · Lesson ${number} · ${symbol.label}</title>
    <defs><linearGradient id="lesson-shade" x1="0" x2="1"><stop offset=".35" stop-color="#050b18" stop-opacity="0"/><stop offset="1" stop-color="#050b18" stop-opacity=".72"/></linearGradient></defs>
    <image href="${escapeXml(background)}" width="1280" height="720" preserveAspectRatio="xMidYMid slice"/>
    <rect width="1280" height="720" fill="url(#lesson-shade)"/>
    <circle cx="1100" cy="160" r="90" fill="#050b18" fill-opacity=".32" stroke="white" stroke-opacity=".28" stroke-width="2"/>
    <g transform="translate(1040 100) scale(5)" fill="none" stroke="white" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${symbol.paths}</g>
    <text x="1200" y="596" text-anchor="end" fill="white" font-family="Arial, Helvetica, sans-serif" font-size="${fontSize}" font-weight="700" letter-spacing="-14">${number}</text>
    <text x="1190" y="654" text-anchor="end" fill="white" fill-opacity=".8" font-family="Arial, Helvetica, sans-serif" font-size="30" font-weight="600" letter-spacing="8">${symbol.label.toUpperCase()}</text>
  </svg>`
}

export function defaultLessonThumbnailUrl(lesson: ThumbnailLesson, course: ThumbnailCourse) {
  // Version the URL when the course art, name, lesson number or content type changes.
  const appearance = JSON.stringify([getCourseDisplayName(course), course.thumbnail, lesson.order, lesson.type])
  let hash = 2166136261
  for (let i = 0; i < appearance.length; i++) hash = Math.imul(hash ^ appearance.charCodeAt(i), 16777619)
  return `/api/lesson/${encodeURIComponent(lesson.id)}/thumbnail?v=${(hash >>> 0).toString(16)}`
}

export function getLessonThumbnailUrl(lesson: ThumbnailLesson, course: ThumbnailCourse) {
  return lessonThumbnailUrl(lesson.thumbnail) || defaultLessonThumbnailUrl(lesson, course)
}

export function fallbackLessonThumbnail(lesson: ThumbnailLesson, course: ThumbnailCourse) {
  const courseTitle = getCourseDisplayName(course)
  const svg = generateLessonThumbnailSvg({ courseTitle, order: lesson.order, type: lesson.type, background: generateCourseCoverDataUrl(courseTitle) })
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}
