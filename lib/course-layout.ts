import { createHash } from 'crypto'
import { readdir, readFile } from 'fs/promises'
import { basename, dirname, extname, join, relative } from 'path'
import { getLessonType, getMimeType, slugify } from '@/lib/utils'
import { isMetadataFileName } from '@/lib/course-metadata'

export interface DiscoveredLesson {
  filePath: string
  title: string
  slug?: string
  order: number
  contentPath: string | null
  resources: string[]
}

export interface DiscoveredModule {
  name: string
  slug: string
  directory: string
  order: number
  lessons: DiscoveredLesson[]
}

type Metadata = Record<string, unknown>
const auxiliaryDirectories = new Set(['assets', 'resources'])
const subtitles = new Set(['.srt', '.vtt'])

export function naturalCompare(a: string, b: string) {
  return a.localeCompare(b, 'en', { numeric: true })
}

async function readMetadata(path: string): Promise<Metadata | null> {
  try {
    const data = JSON.parse(await readFile(path, 'utf8'))
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function order(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function folderOrder(name: string) {
  return Number(name.match(/^\d+/)?.[0] ?? 9999)
}

function isContent(name: string) {
  return !name.startsWith('.') && !isMetadataFileName(name)
    && !['lesson.json', 'quiz_cache.json'].includes(name.toLowerCase())
    && !subtitles.has(extname(name).toLowerCase())
    && getLessonType(getMimeType(name)) !== 'OTHER'
}

async function entries(directory: string) {
  return (await readdir(directory, { withFileTypes: true }))
    .filter(entry => !entry.name.startsWith('.'))
    .sort((a, b) => naturalCompare(a.name, b.name))
}

async function resourceFiles(directory: string, depth = 0): Promise<string[]> {
  if (depth > 12) return []
  let children
  try {
    children = await entries(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const files: string[] = []
  for (const child of children) {
    if (child.isFile()) files.push(join(directory, child.name))
    else if (child.isDirectory()) files.push(...await resourceFiles(join(directory, child.name), depth + 1))
  }
  return files
}

async function folderLesson(directory: string, metadata: Metadata | null): Promise<DiscoveredLesson | null> {
  const files = (await entries(directory)).filter(entry => entry.isFile() && isContent(entry.name))
  const primary = files.find(file => /^video\.[^.]+$/i.test(file.name) && getMimeType(file.name).startsWith('video/'))
    || files.find(file => getMimeType(file.name).startsWith('video/'))
    || files.find(file => /^index\.html?$/i.test(file.name))
    || files.find(file => ['AUDIO', 'PDF', 'MARKDOWN', 'TEXT', 'HTML'].includes(getLessonType(getMimeType(file.name))))
  const attachments = await resourceFiles(join(directory, 'resources'))
  const primaryPath = primary ? join(directory, primary.name) : attachments.find(path => isContent(basename(path)))
  if (!primaryPath) return null // Empty/incomplete downloads are not playable lessons.
  const html = files.find(file => /^index\.html?$/i.test(file.name))
  const contentPath = html && join(directory, html.name) !== primaryPath ? join(directory, html.name) : null
  const identity = text(metadata?.lessonId) || text(metadata?.recording_id) || directory
  return {
    filePath: primaryPath,
    title: text(metadata?.title) || basename(directory).replace(/^\d+\s*[-_.]\s*/, ''),
    slug: `folder-${createHash('sha256').update(identity).digest('hex').slice(0, 20)}`,
    order: order(metadata?.lessonIndex, order(metadata?.lesson_number, folderOrder(basename(directory)))),
    contentPath,
    resources: Array.from(new Set([
      ...files.map(file => join(directory, file.name)), ...attachments,
    ])).filter(path => path !== primaryPath && path !== contentPath),
  }
}

/** Read-only discovery: both flat libraries and exported lesson folders use this model. */
export async function discoverCourseLayout(coursePath: string) {
  const manifest = await readMetadata(join(coursePath, '.course.json'))
  const manifestModules = Array.isArray(manifest?.modules)
    ? manifest.modules.filter((value): value is Metadata => Boolean(value && typeof value === 'object' && !Array.isArray(value)))
    : []
  const declaredDirectories = new Set(manifestModules
    .map(module => module.moduleDirName)
    .filter((name): name is string => typeof name === 'string' && Boolean(name) && !/[\\/]/.test(name) && !['.', '..'].includes(name)))
  const modules = new Map<string, DiscoveredModule>()
  const candidates: Array<{ directory: string; parent: string; metadata: Metadata | null }> = []

  function getModule(directoryName: string, metadata: Metadata | null = null) {
    const key = directoryName || '.'
    let module = modules.get(key)
    if (!module) {
      const declared = manifestModules.find(item => item.moduleDirName === directoryName)
      module = {
        name: text(declared?.title) || text(metadata?.moduleTitle) || directoryName || 'Lessons',
        slug: directoryName ? slugify(directoryName) : 'root-lessons',
        directory: join(coursePath, directoryName),
        order: order(declared?.index, order(metadata?.moduleIndex, directoryName ? folderOrder(directoryName) : 0)),
        lessons: [],
      }
      modules.set(key, module)
    }
    return module
  }

  async function inspectModule(directory: string, directoryName: string, isRoot = false) {
    const children = await entries(directory)
    const flatFiles = children.filter(entry => entry.isFile() && isContent(entry.name)
      && !(isRoot && /^(index\.html?|cover\.[^.]+|thumbnail\.[^.]+)$/i.test(entry.name)))
    if (flatFiles.length) {
      getModule(directoryName).lessons.push(...flatFiles.map((file, index) => ({
        filePath: join(directory, file.name), title: basename(file.name, extname(file.name)),
        order: index, contentPath: null, resources: [],
      })))
    }
    if (!isRoot) {
      for (const child of children.filter(entry => entry.isDirectory() && !auxiliaryDirectories.has(entry.name.toLowerCase()))) {
        const lessonDirectory = join(directory, child.name)
        candidates.push({ directory: lessonDirectory, parent: directoryName, metadata: await readMetadata(join(lessonDirectory, 'lesson.json')) })
      }
    }
  }

  await inspectModule(coursePath, '', true)
  for (const child of (await entries(coursePath)).filter(entry => entry.isDirectory() && !auxiliaryDirectories.has(entry.name.toLowerCase()))) {
    const directory = join(coursePath, child.name)
    const metadata = await readMetadata(join(directory, 'lesson.json'))
    const children = await entries(directory)
    const isLesson = metadata || (children.some(entry => entry.name === 'index.html') && children.some(entry => entry.name === 'video.mp4'))
    if (isLesson) candidates.push({ directory, parent: '', metadata })
    else if (!declaredDirectories.size || declaredDirectories.has(child.name)) await inspectModule(directory, child.name)
  }

  // Prefer the original path when old exports contain copies with the same lesson ID.
  const canonical = (candidate: typeof candidates[number]) => {
    const declared = text(candidate.metadata?.relativePath)
    return declared && relative(coursePath, candidate.directory).replace(/\\/g, '/') === dirname(declared) ? 0 : 1
  }
  candidates.sort((a, b) => canonical(a) - canonical(b) || naturalCompare(a.directory, b.directory))
  const seen = new Set<string>()
  for (const candidate of candidates) {
    const lesson = await folderLesson(candidate.directory, candidate.metadata)
    if (!lesson) continue
    const id = text(candidate.metadata?.lessonId) || text(candidate.metadata?.recording_id)
    if (id && seen.has(id)) continue
    if (id) seen.add(id)
    const declaredModule = candidate.metadata?.moduleDirName
    // Metadata can name a module, but can never escape the course directory.
    const moduleName = typeof declaredModule === 'string' && !/[\\/]/.test(declaredModule)
      && !['.', '..'].includes(declaredModule) ? declaredModule : candidate.parent
    // Path-based fallback identities remain stable when the library is mounted elsewhere.
    if (!id) lesson.slug = `folder-${createHash('sha256').update(relative(coursePath, candidate.directory)).digest('hex').slice(0, 20)}`
    getModule(moduleName, candidate.metadata).lessons.push(lesson)
  }

  const discovered = Array.from(modules.values()).filter(module => module.lessons.length)
    .sort((a, b) => a.order - b.order || naturalCompare(a.name, b.name))
  for (const module of discovered) module.lessons.sort((a, b) => a.order - b.order || naturalCompare(a.filePath, b.filePath))
  return { title: text(manifest?.courseName), modules: discovered }
}
