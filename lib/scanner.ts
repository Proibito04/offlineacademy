import { prisma } from '@/lib/prisma'
import { readdir, stat } from 'fs/promises'
import { join, relative, extname, basename, dirname } from 'path'
import { getMimeType, getLessonType, slugify } from '@/lib/utils'
import { scanVideoMetadata } from '@/lib/video-metadata'
import { getCourseThumbnail } from '@/lib/thumbnail-index'
import { getLocalThumbnailUrl } from '@/lib/thumbnail-index-server'
import { ensureModuleQuizCache, syncQuizLessonFromCache, shouldSkipQuizGeneration } from '@/lib/quiz'
import { applyCourseMetadata, isMetadataFileName, readCourseMetadataFile } from '@/lib/course-metadata'
import { getLocalCourseThumbnailPath, ensurePublicThumbnail } from '@/lib/course-thumbnail-utils'
import { buildSubtitleTrackMap } from '@/lib/subtitles'
import { writeFile, mkdir } from 'fs/promises'
import { existsSync } from 'fs'
import { getCoursesRootPath } from '@/lib/course-settings'
import { discoverCourseLayout, type DiscoveredModule } from '@/lib/course-layout'
import { saveImportedLesson } from '@/lib/lesson-import'
import { courseLessonStateKey, readCourseLessonState, RemovedCourseLessonError } from '@/lib/course-lesson-state'
import { isLessonUploadPath } from '@/lib/lesson-upload-storage'
import { hasCustomCourseCover } from '@/lib/course-cover'
import { initializeTranscriptionQueue, queueLessonTranscription } from '@/lib/transcript-store'
import { databaseWrite } from '@/lib/background-jobs'

export { getCoursesRootPath } from '@/lib/course-settings'

/**
 * Download and save course thumbnail locally
 */
async function downloadCourseThumbnail(courseName: string, courseSlug: string): Promise<string | null> {
  try {
    const thumbnailUrl = getCourseThumbnail(courseName, courseSlug)
    if (!thumbnailUrl) return null

    const thumbDir = join(process.cwd(), 'public', 'thumbnails', 'courses')
    if (!existsSync(thumbDir)) {
      await mkdir(thumbDir, { recursive: true })
    }

    const response = await fetch(thumbnailUrl)
    if (!response.ok) return null

    const buffer = await response.arrayBuffer()

    // Determine extension from Content-Type header (more reliable than URL)
    const contentType = response.headers.get('content-type') || ''
    let primaryExt = '.png'
    if (contentType.includes('svg')) primaryExt = '.svg'
    else if (contentType.includes('jpeg') || contentType.includes('jpg')) primaryExt = '.jpg'
    else if (contentType.includes('png')) primaryExt = '.png'
    else if (contentType.includes('gif')) primaryExt = '.gif'
    else if (contentType.includes('webp')) primaryExt = '.webp'

    // Fallback to URL-based detection
    if (primaryExt === '.png' && thumbnailUrl.includes('.svg')) primaryExt = '.svg'

    // Save both .svg and .png versions to prevent 404s
    const extensionsToSave = primaryExt === '.svg' ? ['.svg', '.png'] : ['.png', '.svg']
    
    let returnedPath = ''
    
    for (const ext of extensionsToSave) {
      const filename = `${courseSlug}-thumb${ext}`
      const filepath = join(thumbDir, filename)
      
      // For the secondary format, convert if needed
      if (ext !== primaryExt) {
        // We already have the buffer, just save with different extension
        await writeFile(filepath, Buffer.from(buffer))
      } else {
        await writeFile(filepath, Buffer.from(buffer))
      }
      
      if (!returnedPath) {
        returnedPath = `/thumbnails/courses/${filename}`
      }
      
      console.log(`Downloaded thumbnail for ${courseName} (${ext})`)
    }
    
    return returnedPath
  } catch (error) {
    console.warn(`Failed to download thumbnail for ${courseName}:`, error)
    return null
  }
}

interface ScanResult {
  coursesCreated: number
  coursesUpdated: number
  coursesDeleted: number
  modulesCreated: number
  modulesUpdated: number
  lessonsCreated: number
  lessonsUpdated: number
  videosScanned: number
  videosUpdated: number
  errors: string[]
}

interface CourseMetadata {
  title: string
  description?: string
  thumbnail?: string
  icon?: string
  tags: string[]
  metadata: Record<string, any>
}

const COURSE_METADATA_MAPPINGS: Record<string, CourseMetadata> = {
  'hashicorp': {
    title: 'HashiCorp Certified',
    description: 'Official HashiCorp certification courses for Terraform, Vault, Consul, and Nomad',
    tags: ['hashicorp', 'terraform', 'vault', 'consul', 'nomad', 'certification'],
    metadata: { vendor: 'HashiCorp', certifications: ['Terraform Associate', 'Vault Associate', 'Consul Associate'] },
  },
  'terraform': {
    title: 'Terraform',
    description: 'Infrastructure as Code with Terraform - from basics to advanced patterns',
    tags: ['iac', 'terraform', 'hashicorp', 'cloud', 'devops'],
    metadata: { provider: 'HashiCorp', registry: 'registry.terraform.io' },
  },
  'jenkins': {
    title: 'Jenkins CI/CD',
    description: 'Complete Jenkins pipeline automation - from basics to advanced declarative pipelines',
    tags: ['ci/cd', 'jenkins', 'automation', 'pipeline', 'devops'],
    metadata: { url: 'https://www.jenkins.io', plugins: ['Pipeline', 'Blue Ocean', 'GitHub Integration'] },
  },
  'kubernetes': {
    title: 'Kubernetes',
    description: 'Container orchestration with Kubernetes - fundamentals to advanced operations',
    tags: ['k8s', 'kubernetes', 'containers', 'orchestration', 'cloud-native'],
    metadata: { versions: ['1.28', '1.29', '1.30'], cni: ['Calico', 'Cilium', 'Flannel'] },
  },
  'docker': {
    title: 'Docker & Containers',
    description: 'Container fundamentals - Docker, Podman, Buildah, and container best practices',
    tags: ['docker', 'containers', 'podman', 'containerd', 'buildah'],
    metadata: { registry: 'Docker Hub', runtimes: ['containerd', 'cri-o', 'runc'] },
  },
  'ansible': {
    title: 'Ansible Automation',
    description: 'Infrastructure automation with Ansible - playbooks, roles, collections, and AWX',
    tags: ['ansible', 'automation', 'configuration-management', 'redhat'],
    metadata: { galaxy: 'galaxy.ansible.com', collections: ['community.general', 'community.docker', 'kubernetes.core'] },
  },
  'prometheus': {
    title: 'Prometheus & Grafana',
    description: 'Monitoring and observability with Prometheus, Grafana, Alertmanager, and Loki',
    tags: ['monitoring', 'prometheus', 'grafana', 'observability', 'alerting'],
    metadata: { stack: ['Prometheus', 'Grafana', 'Alertmanager', 'Loki', 'Tempo'] },
  },
  'github-actions': {
    title: 'GitHub Actions CI/CD',
    description: 'CI/CD pipelines with GitHub Actions - workflows, reusable actions, and self-hosted runners',
    tags: ['github', 'actions', 'ci/cd', 'workflows', 'automation'],
    metadata: { marketplace: 'GitHub Marketplace', runners: ['ubuntu-latest', 'windows-latest', 'macos-latest', 'self-hosted'] },
  },
  'linux': {
    title: 'Linux System Administration',
    description: 'Linux fundamentals - shell scripting, systemd, networking, security, and performance tuning',
    tags: ['linux', 'shell', 'bash', 'systemd', 'networking', 'security'],
    metadata: { distros: ['Ubuntu', 'Debian', 'RHEL', 'Fedora', 'Arch'], shells: ['bash', 'zsh', 'fish'] },
  },
  'python': {
    title: 'Python Programming',
    description: 'Python programming - from basics to advanced async, testing, and packaging',
    tags: ['python', 'programming', 'async', 'testing', 'packaging'],
    metadata: { versions: ['3.10', '3.11', '3.12'], frameworks: ['FastAPI', 'Django', 'Flask', 'Pydantic'] },
  },
  'go': {
    title: 'Go Programming',
    description: 'Go programming - concurrency, microservices, CLI tools, and performance',
    tags: ['go', 'golang', 'concurrency', 'microservices', 'cli'],
    metadata: { versions: ['1.21', '1.22'], tools: ['go modules', 'golangci-lint', 'delve'] },
  },
  'aws': {
    title: 'Amazon Web Services',
    description: 'AWS cloud services - compute, storage, networking, serverless, and security',
    tags: ['aws', 'cloud', 'serverless', 'infrastructure', 'devops'],
    metadata: { regions: ['us-east-1', 'us-west-2', 'eu-west-1'], certifications: ['Solutions Architect', 'Developer', 'SysOps'] },
  },
  'azure': {
    title: 'Microsoft Azure',
    description: 'Azure cloud platform - compute, storage, networking, DevOps, and AI services',
    tags: ['azure', 'cloud', 'microsoft', 'devops', 'ai'],
    metadata: { regions: ['East US', 'West Europe', 'Southeast Asia'], certifications: ['AZ-104', 'AZ-204', 'AZ-400'] },
  },
  'gcp': {
    title: 'Google Cloud Platform',
    description: 'Google Cloud - compute, storage, BigQuery, Kubernetes Engine, and AI/ML',
    tags: ['gcp', 'google-cloud', 'bigquery', 'kubernetes', 'ai'],
    metadata: { regions: ['us-central1', 'europe-west1', 'asia-northeast1'], certifications: ['Cloud Architect', 'Data Engineer', 'DevOps Engineer'] },
  },
}

interface ScanOptions {
  // Explicit opt-out for discovery-only callers. Ordinary quick scans fill missing durations.
  skipVideoMetadata?: boolean
  maxConcurrency?: number
  maxLessonsPerCourse?: number
  maxModulesPerCourse?: number
  batchSize?: number
}

interface ScanResult {
  coursesCreated: number
  coursesUpdated: number
  coursesDeleted: number
  modulesCreated: number
  modulesUpdated: number
  lessonsCreated: number
  lessonsUpdated: number
  errors: string[]
}

// Utility for concurrent task processing with limited concurrency
async function parallelLimit<T>(
  items: T[],
  processor: (item: T) => Promise<void>,
  concurrency: number
): Promise<void> {
  const queue = [...items]
  let running = 0

  async function processNext() {
    if (queue.length === 0 && running === 0) return

    const item = queue.shift()
    if (!item) return

    running++
    try {
      await processor(item)
    } finally {
      running--
      processNext()
    }
  }

  // Start initial workers
  while (running < concurrency && queue.length > 0) {
    processNext()
  }

  // Wait for all to complete
  while (running > 0) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

interface ScanOptions {
  skipVideoMetadata?: boolean
  maxConcurrency?: number
  maxLessonsPerCourse?: number
  maxModulesPerCourse?: number
  autoFetchQuizzes?: boolean
  quizApiSource?: 'the-trivia-api' | 'quizapi'
  batchSize?: number
}

async function scanCourses(options: ScanOptions = {}): Promise<ScanResult> {
  const { 
    maxLessonsPerCourse = 500,
    maxModulesPerCourse = 50,
    batchSize = 50,
    autoFetchQuizzes = false,
    quizApiSource = 'quizapi',
  } = options

  const result: ScanResult = {
    coursesCreated: 0,
    coursesUpdated: 0,
    coursesDeleted: 0,
    modulesCreated: 0,
    modulesUpdated: 0,
    lessonsCreated: 0,
    lessonsUpdated: 0,
    videosScanned: 0,
    videosUpdated: 0,
    errors: [],
  }

  try {
    const coursesRoot = await getCoursesRootPath()
    const rootStat = await stat(coursesRoot).catch(() => null)
    if (!rootStat || !rootStat.isDirectory()) {
      result.errors.push('Courses root directory not found: ' + coursesRoot)
      return result
    }

    await initializeTranscriptionQueue()

    // Get all existing courses in one query to avoid N+1
    const existingCourses = await prisma.course.findMany({
      select: { id: true, slug: true, name: true, path: true, hidden: true, description: true, thumbnail: true, displayName: true }
    })
    const existingCourseMap = new Map(existingCourses.map(c => [c.slug, c]))

    const hiddenCourseSlugs = new Set(
      existingCourses.filter(c => c.hidden).map(c => c.slug)
    )

    const courseDirs = await readdir(coursesRoot, { withFileTypes: true })
    let courses = courseDirs.filter(d => d.isDirectory() && !d.name.startsWith('.') && !hiddenCourseSlugs.has(slugify(d.name)))
    // A folder that is present but looks empty (unreadable, still syncing, a bare
    // mount point) is skipped below; it must never count as a removed course.
    const presentSlugs = new Set(courses.map(course => slugify(course.name)))

    // Discover content before changing the database; nested and flat courses share one model.
    const layouts = new Map<string, Awaited<ReturnType<typeof discoverCourseLayout>>>()
    const strictCourses: typeof courses = []
    for (const courseDir of courses) {
      const coursePath = join(coursesRoot, courseDir.name)
      const layout = await discoverCourseLayout(coursePath)
      layouts.set(courseDir.name, layout)
      const managedCourse = existingCourseMap.get(slugify(courseDir.name))
      if (layout.modules.length || (managedCourse && await readCourseLessonState(managedCourse.id))) {
        strictCourses.push(courseDir)
      } else {
        result.errors.push(`Skipping empty course folder: ${courseDir.name}`)
      }
    }
    courses = strictCourses

    // Batch upsert courses
    const courseUpserts = courses
      .map((courseDir) => ({
        where: { slug: slugify(courseDir.name) },
        update: { 
          name: courseDir.name, 
          path: join(coursesRoot, courseDir.name),
        },
        create: { 
          name: courseDir.name, 
          slug: slugify(courseDir.name), 
          path: join(coursesRoot, courseDir.name),
        },
      }))

    // Process in batches to avoid memory issues
    for (let i = 0; i < courseUpserts.length; i += batchSize) {
      const batch = courseUpserts.slice(i, i + batchSize)
      await prisma.$transaction(
        batch.map(upsert => prisma.course.upsert(upsert))
      )
    }

    // Get updated courses
    const updatedCourses = await prisma.course.findMany({
      where: { slug: { in: courses.map(c => slugify(c.name)) } },
      select: { id: true, slug: true, name: true }
    })
    const courseMap = new Map(updatedCourses.map(c => [c.slug, c]))

    // Now process modules and lessons with better batching
    for (const courseDir of courses) {
      if (result.errors.length > 50) break // Stop if too many errors
      
      const courseSlug = slugify(courseDir.name)
      const course = courseMap.get(courseSlug)
      if (!course) continue

      const existingCourse = existingCourseMap.get(courseSlug)
      if (!existingCourse) result.coursesCreated++
      else result.coursesUpdated++

      const courseLowerName = courseDir.name.toLowerCase()
      let courseMetadata: CourseMetadata | null = null
      for (const [key, meta] of Object.entries(COURSE_METADATA_MAPPINGS)) {
        if (courseLowerName.includes(key)) {
          courseMetadata = meta
          break
        }
      }

      const coursePath = join(coursesRoot, courseDir.name)
      const courseJsonMetadata = await readCourseMetadataFile(coursePath)
      if (courseJsonMetadata) {
        await applyCourseMetadata(course.id, courseJsonMetadata.metadata, `course-json:${courseJsonMetadata.fileName}`)
      }

      const layout = layouts.get(courseDir.name)!
      if (layout.title) await applyCourseMetadata(course.id, { title: layout.title }, 'course-manifest')
      await scanModules(course.id, coursePath, courseSlug, coursesRoot, result, layout.modules, maxModulesPerCourse, maxLessonsPerCourse, autoFetchQuizzes, quizApiSource)
      
      // User-selected covers take priority over images discovered during a scan.
      if (hasCustomCourseCover(existingCourseMap.get(courseSlug) || { slug: courseSlug })) continue

      // Step 1: Local image scanner - check course folder root for cover/thumbnail images
      const localThumbPath = await getLocalCourseThumbnailPath(coursePath)
      let finalThumbnail: string | null = null
      if (localThumbPath) {
        finalThumbnail = await ensurePublicThumbnail(courseSlug, localThumbPath)
      }
      
      if (courseMetadata) {
        const existingCourse = existingCourseMap.get(courseSlug)
        if (!finalThumbnail) {
          // Only download external thumbnail if no local cover found
          finalThumbnail = existingCourse?.thumbnail ? null : await downloadCourseThumbnail(courseDir.name, courseSlug)
        }
        await applyCourseMetadata(
          course.id,
          {
            displayName: courseMetadata.title,
            description: courseMetadata.description,
            thumbnail: finalThumbnail || undefined,
            tags: courseMetadata.tags,
          },
          'scanner-defaults'
        )
      } else if (finalThumbnail) {
        // Course has local cover but no metadata mapping - still save thumbnail
        await prisma.course.update({
          where: { id: course.id },
          data: { thumbnail: finalThumbnail },
        })
      }
    }

    const staleCourses = existingCourses.filter((c) => !c.hidden && !presentSlugs.has(c.slug))
    if (staleCourses.length > 0) {
      const candidates = staleCourses.map(course => course.id)
      const [lessons, imports] = await Promise.all([
        prisma.lesson.findMany({ where: { module: { courseId: { in: candidates } } },
          select: { filePath: true, module: { select: { courseId: true } } } }),
        prisma.exerciseImport.findMany({ where: { courseId: { in: candidates }, status: { not: 'cancelled' } }, distinct: ['courseId'], select: { courseId: true } }),
      ])
      // Keep courses with app-owned lessons, imports, or files when a mount is missing.
      const retained = new Set(imports.map(item => item.courseId))
      for (const lesson of lessons) if (isLessonUploadPath(lesson.filePath)) retained.add(lesson.module.courseId)
      const staleIds = candidates.filter(id => !retained.has(id))
      // Deleting a course cascades to the learner's history. Keep any course the
      // learner has used, so a renamed folder or failed mount cannot erase it.
      const lessonHistory = {
        OR: [
          { progress: { some: {} } }, { bookmarks: { some: {} } }, { quizAttempts: { some: {} } },
          { note: { isNot: null } }, { attachments: { some: {} } },
          { exerciseVersions: { some: { attempts: { some: {} } } } },
        ],
      }
      result.coursesDeleted = await databaseWrite(() => prisma.$transaction(async tx => {
        const where = {
          id: { in: staleIds }, hidden: false, files: { none: {} },
          progress: { none: {} }, bookmarks: { none: {} },
          modules: { none: { lessons: { some: lessonHistory } } },
        }
        const removable = await tx.course.findMany({ where, select: { id: true } })
        if (!removable.length) return 0
        await tx.setting.deleteMany({ where: { key: { in: removable.map(course => courseLessonStateKey(course.id)) } } })
        return (await tx.course.deleteMany({ where })).count
      }))
      const kept = staleCourses.length - result.coursesDeleted
      if (kept > 0) {
        result.errors.push(`Kept ${kept} course(s) whose folder is missing because they have your progress, notes or files. Restore the folder or delete the course to remove them.`)
      }
    }

  } catch (error) {
    result.errors.push('Failed to scan courses root: ' + error)
  }

  return result
}

export async function scanCoursesDirectory(options: ScanOptions = {}): Promise<ScanResult> {
  return scanCoursesWithMetadata(options, false)
}

export async function scanCoursesFull(options: ScanOptions = {}): Promise<ScanResult> {
  return scanCoursesWithMetadata(options, true)
}

async function scanCoursesWithMetadata(options: ScanOptions, refresh: boolean): Promise<ScanResult> {
  const result = await scanCourses(options)
  if (options.skipVideoMetadata === true && !refresh) return result

  try {
    // Inspect saved videos after discovery, including hidden courses and uploads
    // outside the imported directory tree. Metadata writes preserve lesson history.
    const metadata = await scanVideoMetadata({ refresh })
    result.videosScanned = metadata.videosScanned
    result.videosUpdated = metadata.videosUpdated
    result.errors.push(...metadata.errors)
  } catch (error) {
    result.errors.push('Failed to scan video metadata: ' + error)
  }
  return result
}

async function scanModules(
  courseId: string,
  coursePath: string,
  courseSlug: string,
  coursesRoot: string,
  result: ScanResult,
  modules: DiscoveredModule[],
  maxModulesPerCourse: number,
  maxLessonsPerCourse: number,
  autoFetchQuizzes: boolean,
  quizApiSource: 'the-trivia-api' | 'quizapi'
) {
  try {
    const existing = await prisma.module.findMany({ where: { courseId }, select: { slug: true } })
    const existingSlugs = new Set(existing.map(module => module.slug))
    for (const [index, discovered] of Array.from(modules.slice(0, maxModulesPerCourse).entries())) {
      const data = {
        name: discovered.name,
        order: index,
        directory: relative(coursePath, discovered.directory).replace(/\\/g, '/'),
      }
      const module = await prisma.module.upsert({
        where: { courseId_slug: { courseId, slug: discovered.slug } },
        update: data,
        create: { ...data, slug: discovered.slug, courseId },
      })
      if (existingSlugs.has(discovered.slug)) result.modulesUpdated++
      else result.modulesCreated++
      await scanLessons(courseId, module.id, discovered, coursesRoot, result, maxLessonsPerCourse, autoFetchQuizzes, quizApiSource)
    }
    // Retire unused metadata/pages that older scanners exposed as separate lessons.
    const contentPaths = modules.flatMap(module => module.lessons)
      .flatMap(lesson => lesson.contentPath ? [relative(coursesRoot, lesson.contentPath).replace(/\\/g, '/')] : [])
    await prisma.lesson.deleteMany({ where: {
      module: { courseId },
      OR: [{ fileName: 'lesson.json' }, { filePath: { in: contentPaths } }],
      progress: { none: {} }, bookmarks: { none: {} }, quizAttempts: { none: {} }, quiz: null,
      note: null, attachments: { none: {} }, courseFileLinks: { none: {} },
    } })
    // An emptied module remains a valid destination in a course the user manages.
    if (!await readCourseLessonState(courseId)) {
      await prisma.module.deleteMany({ where: {
        courseId, lessons: { none: {} }, progress: { none: {} }, bookmarks: { none: {} },
      } })
    }
  } catch (error) {
    result.errors.push('Failed to scan modules for course ' + courseSlug + ': ' + error)
  }
}

async function scanLessons(
  courseId: string,
  moduleId: string,
  discovered: DiscoveredModule,
  coursesRoot: string,
  result: ScanResult,
  maxLessonsPerCourse: number,
  autoFetchQuizzes: boolean,
  quizApiSource: 'the-trivia-api' | 'quizapi'
) {
  const modulePath = discovered.directory
  try {
    const moduleJsonMetadata = await readCourseMetadataFile(modulePath)
    if (moduleJsonMetadata) {
      await applyCourseMetadata(courseId, moduleJsonMetadata.metadata, `module-json:${basename(modulePath)}/${moduleJsonMetadata.fileName}`)
    }

    // Track slugs within this module so same-name files do not overwrite each other.
    const moduleSeenSlugs = new Set<string>()

    if (autoFetchQuizzes) {
      await ensureModuleQuizCache({
        modulePath,
        topic: basename(modulePath),
        source: quizApiSource,
      }).catch((error) => {
        result.errors.push('Failed to warm quiz cache for ' + modulePath + ': ' + error)
      })
    }

    const selectedFiles = discovered.lessons.slice(0, maxLessonsPerCourse)
    const subtitleMaps = new Map<string, ReturnType<typeof buildSubtitleTrackMap>>()
    for (const directory of Array.from(new Set(selectedFiles.map(file => dirname(file.filePath))))) {
      const entries = await readdir(directory, { withFileTypes: true })
      const files = entries.filter(entry => entry.isFile()).map(entry => entry.name)
      subtitleMaps.set(directory, buildSubtitleTrackMap(
        files.filter(name => !['.srt', '.vtt'].includes(extname(name).toLowerCase())),
        files.filter(name => ['.srt', '.vtt'].includes(extname(name).toLowerCase())),
        name => relative(coursesRoot, join(directory, name)).replace(/\\/g, '/')
      ))
    }

    const lessonRecords: Array<{ slug: string; baseName: string; created: boolean }> = []

    for (let index = 0; index < selectedFiles.length; index += 1) {
      const file = selectedFiles[index]
      const relativePath = relative(coursesRoot, file.filePath).replace(/\\/g, '/')
      const mimeType = getMimeType(file.filePath)
      const lessonType = getLessonType(mimeType)
      const baseName = basename(file.filePath, extname(file.filePath))
      const baseSlug = file.slug || slugify(baseName)

      let lessonSlug = baseSlug
      if (moduleSeenSlugs.has(lessonSlug)) {
        const typedSlug = `${baseSlug}-${lessonType.toLowerCase()}`
        lessonSlug = typedSlug
        let suffix = 2
        while (moduleSeenSlugs.has(lessonSlug)) {
          lessonSlug = `${typedSlug}-${suffix}`
          suffix += 1
        }
      }
      moduleSeenSlugs.add(lessonSlug)

      const subtitleTracks = subtitleMaps.get(dirname(file.filePath))?.get(baseName) || []
      const defaultSubtitle = subtitleTracks.find(track => track.isDefault) || subtitleTracks[0] || null

      let imported
      try {
        imported = await saveImportedLesson(courseId, {
          title: file.title,
          slug: lessonSlug,
          order: index,
          filePath: relativePath,
          fileName: basename(file.filePath),
          mimeType,
          type: lessonType,
          contentPath: file.contentPath ? relative(coursesRoot, file.contentPath).replace(/\\/g, '/') : null,
          subtitlePath: defaultSubtitle?.src || null,
          moduleId,
        })
      } catch (error) {
        if (error instanceof RemovedCourseLessonError) continue
        throw error
      }
      const { lesson, created } = imported

      await prisma.$transaction([
        prisma.lessonResource.deleteMany({ where: { lessonId: lesson.id } }),
        ...file.resources.map((path, order) => prisma.lessonResource.create({ data: {
          lessonId: lesson.id,
          title: basename(path),
          filePath: relative(coursesRoot, path).replace(/\\/g, '/'),
          mimeType: getMimeType(path),
          order,
        } })),
        prisma.subtitleTrack.deleteMany({ where: { lessonId: lesson.id } }),
        ...subtitleTracks.map(track => prisma.subtitleTrack.create({
          data: {
            lessonId: lesson.id,
            src: track.src,
            lang: track.lang,
            label: track.label,
            format: track.format,
            isDefault: track.src === defaultSubtitle?.src,
          },
        })),
      ])

      try {
        await queueLessonTranscription(lesson.id, { created })
      } catch (error) {
        // Media remains playable even if queueing fails; the next scan can recover it.
        result.errors.push(`Failed to queue transcription for ${relativePath}: ${error}`)
      }

      lessonRecords.push({ slug: lessonSlug, baseName, created })
    }

    const moduleShouldSkipQuiz = await shouldSkipQuizGeneration(modulePath, basename(modulePath))

    // Update counts for non-quiz lessons first
    const newLessons = lessonRecords.filter(record => record.created)
    result.lessonsCreated += newLessons.length
    result.lessonsUpdated += lessonRecords.length - newLessons.length

    if (!moduleShouldSkipQuiz) {
      if (autoFetchQuizzes) {
        await ensureModuleQuizCache({
          modulePath,
          topic: basename(modulePath),
          source: quizApiSource,
        }).catch((error) => {
          result.errors.push('Failed to warm quiz cache for ' + modulePath + ': ' + error)
        })
      }

      const quizSync = await syncQuizLessonFromCache({
        moduleId,
        modulePath,
        courseRoot: coursesRoot,
        topic: basename(modulePath),
        source: quizApiSource,
        lessonOrder: lessonRecords.length,
        autoFetch: autoFetchQuizzes,
      })

      if (quizSync) {
        if (quizSync.created) result.lessonsCreated += 1
        else result.lessonsUpdated += 1
      }
    } else if (!await readCourseLessonState(courseId)) {
      await prisma.lesson.deleteMany({ where: { moduleId, type: 'QUIZ', slug: 'quiz', note: null, attachments: { none: {} }, courseFileLinks: { none: {} } } }).catch(() => {})
    }
  } catch (error) {
    result.errors.push('Failed to scan lessons: ' + error)
  }
}


export async function getCourseStats(courseId: string) {
  const [modulesCount, lessonsCount] = await Promise.all([
    prisma.module.count({ where: { courseId } }),
    prisma.lesson.count({ where: { module: { courseId } } }),
  ])
  return { modulesCount, lessonsCount }
}
