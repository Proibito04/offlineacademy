import { readFile, realpath, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import sharp from 'sharp'
import { getCoursesRootPath } from '@/lib/course-settings'
import { generateCourseCoverDataUrl, hasCustomCourseCover } from '@/lib/course-cover'
import { getCourseDisplayName } from '@/lib/course-display'
import type { ThumbnailCourse } from '@/lib/lesson-thumbnail'

const MAX_IMAGE_BYTES = 16 * 1024 * 1024
const images = new Map<string, Promise<string>>()

function cachedImage(key: string, build: () => Promise<string>) {
  const previous = images.get(key)
  if (previous) return previous
  if (images.size >= 16) images.delete(images.keys().next().value!)
  const result = build().catch(error => { images.delete(key); throw error })
  images.set(key, result)
  return result
}

export async function courseThumbnailBackground(course: ThumbnailCourse & {
  slug: string
  cover: { data: Uint8Array; contentType: string } | null
}) {
  if (course.cover && hasCustomCourseCover(course)) {
    return `data:${course.cover.contentType};base64,${Buffer.from(course.cover.data).toString('base64')}`
  }
  const fallback = () => generateCourseCoverDataUrl(getCourseDisplayName(course))
  const thumbnail = course.thumbnail?.split('?')[0]
  if (!thumbnail) return fallback()

  try {
    let root: string
    let path: string
    if (thumbnail.startsWith('/thumbnails/courses/')) {
      root = resolve(process.cwd(), 'public', 'thumbnails', 'courses')
      path = resolve(root, decodeURIComponent(thumbnail.slice('/thumbnails/courses/'.length)))
    } else if (thumbnail.startsWith('/api/files/')) {
      root = resolve(await getCoursesRootPath())
      path = resolve(root, decodeURIComponent(thumbnail.slice('/api/files/'.length)))
    } else {
      return fallback()
    }
    const realRoot = await realpath(root)
    const realImage = await realpath(path)
    if (!realImage.startsWith(realRoot + sep)) return fallback()
    if (!['.jpg', '.jpeg', '.png', '.webp', '.gif', '.svg'].includes(extname(realImage).toLowerCase())) return fallback()
    const info = await stat(realImage)
    if (!info.isFile() || info.size > MAX_IMAGE_BYTES) return fallback()
    return await cachedImage(`${realImage}:${info.mtimeMs}:${info.size}`, async () => {
      const data = await readFile(realImage)
      if (data.byteLength > MAX_IMAGE_BYTES) return fallback()
      const image = sharp(data, { limitInputPixels: 40_000_000, animated: false })
      const metadata = await image.metadata()
      // Keep generated vector covers as vectors; fonts are drawn by the browser.
      if (metadata.format === 'svg') return `data:image/svg+xml;base64,${data.toString('base64')}`
      const webp = await image.rotate().resize(1280, 720, { fit: 'cover' }).webp({ quality: 85 }).toBuffer()
      return `data:image/webp;base64,${webp.toString('base64')}`
    })
  } catch {
    return fallback()
  }
}
