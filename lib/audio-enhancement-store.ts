import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { prisma } from '@/lib/prisma'
import { databaseWrite } from '@/lib/background-jobs'
import { getCoursesRootPath } from '@/lib/course-settings'
import { LessonMaterialError, requireVisibleLesson } from '@/lib/lesson-personal-materials'
import { resolveMediaPath } from '@/lib/transcription'
import { AUDIO_PRESET_VERSION, audioEnhancementError, audioSourceFingerprint, enhanceVideoAudio } from '@/lib/audio-enhancement'
import type { AudioEnhancementView } from '@/lib/audio-enhancement-types'

const LEASE_MS = 5 * 60_000
const HEARTBEAT_MS = 30_000
const MAX_ATTEMPTS = 3
const FILE_NAME = /^[0-9a-f-]{36}\/(?:video\.(?:mp4|mkv)|original\.(?:m4a|mka))$/
const RESULT_DIRECTORY = /^[0-9a-f-]{36}$/

export function enhancedAudioDirectory() {
  if (process.env.ENHANCED_AUDIO_DIR?.trim()) return resolve(process.env.ENHANCED_AUDIO_DIR.trim())
  const url = process.env.DATABASE_URL || ''
  if (!url.startsWith('file:') || url === 'file::memory:') throw new Error('Configura ENHANCED_AUDIO_DIR per conservare i video elaborati.')
  const database = url.slice(5).split('?')[0]
  // Prisma resolves relative SQLite URLs against the schema directory.
  return join(dirname(isAbsolute(database) ? database : resolve('prisma', database)), 'enhanced-audio')
}

export async function enhancedAudioPath(name: string) {
  if (!FILE_NAME.test(name)) throw new Error('Riferimento alla traccia audio non valido.')
  const root = await realpath(enhancedAudioDirectory())
  const path = await realpath(join(root, name))
  if (!path.startsWith(root + sep) || !(await stat(path)).isFile()) throw new Error('Traccia audio non disponibile.')
  return path
}

async function lessonContext(lessonId: string) {
  await requireVisibleLesson(lessonId)
  const lesson = await prisma.lesson.findUniqueOrThrow({ where: { id: lessonId }, include: { audioEnhancementJob: true } })
  if (lesson.type !== 'VIDEO') throw new LessonMaterialError('Il miglioramento audio è disponibile per le videolezioni.', 400)
  return lesson
}

async function sourceVersion(lesson: { filePath: string }) {
  const path = await resolveMediaPath(await getCoursesRootPath(), lesson.filePath)
  return { path, fingerprint: await audioSourceFingerprint(path, lesson.filePath) }
}

export async function getAudioEnhancementView(lessonId: string): Promise<AudioEnhancementView> {
  const lesson = await lessonContext(lessonId)
  const job = lesson.audioEnhancementJob
  let fingerprint: string
  try { fingerprint = (await sourceVersion(lesson)).fingerprint }
  catch (error) { return { status: 'failed', stale: Boolean(job), error: audioEnhancementError(error), video: null, originalAudioUrl: null } }
  const stale = Boolean(job && (job.sourceFingerprint !== fingerprint || job.presetVersion !== AUDIO_PRESET_VERSION))
  if (!job || stale) return { status: 'not_generated', stale, error: null, video: null, originalAudioUrl: null }
  if (job.status === 'ready' && job.outputFile && job.originalAudioFile) {
    try {
      const path = await enhancedAudioPath(job.outputFile)
      if ((await stat(path)).size !== job.outputBytes) throw new Error('Incomplete audio')
      if ((await stat(await enhancedAudioPath(job.originalAudioFile))).size !== job.originalAudioBytes) throw new Error('Incomplete backup')
      const version = job.outputFile.split('/')[0]
      return {
        status: 'ready', stale: false, error: null,
        video: { url: `/api/lesson/${encodeURIComponent(lessonId)}/enhanced-audio/file?v=${version}`,
          contentType: job.outputFile.endsWith('.mp4') ? 'video/mp4' : 'video/x-matroska' },
        originalAudioUrl: `/api/lesson/${encodeURIComponent(lessonId)}/enhanced-audio/file?v=${version}&original=1`,
      }
    } catch { return { status: 'failed', stale: false, error: 'Il video elaborato o il backup audio non è disponibile o è incompleto. Puoi rigenerarlo.', video: null, originalAudioUrl: null } }
  }
  if (job.status === 'ready') return { status: 'failed', stale: false, error: 'Il risultato salvato è incompleto. Puoi rigenerarlo.', video: null, originalAudioUrl: null }
  return { status: job.status as AudioEnhancementView['status'], stale: false, error: job.lastError, video: null, originalAudioUrl: null }
}

/** Only queue metadata in HTTP handlers; FFmpeg always runs in the worker. */
export async function queueAudioEnhancement(lessonId: string): Promise<void> {
  const lesson = await lessonContext(lessonId)
  let fingerprint: string
  try { fingerprint = (await sourceVersion(lesson)).fingerprint }
  catch (error) { throw new LessonMaterialError(audioEnhancementError(error), 422) }
  let readyFile: string | null = null
  if (lesson.audioEnhancementJob?.status === 'ready' && lesson.audioEnhancementJob.outputFile) {
    try {
      const path = await enhancedAudioPath(lesson.audioEnhancementJob.outputFile)
      const backup = lesson.audioEnhancementJob.originalAudioFile && await enhancedAudioPath(lesson.audioEnhancementJob.originalAudioFile)
      if ((await stat(path)).size === lesson.audioEnhancementJob.outputBytes && backup &&
          (await stat(backup)).size === lesson.audioEnhancementJob.originalAudioBytes) readyFile = lesson.audioEnhancementJob.outputFile
    } catch { /* A missing or truncated result can be regenerated explicitly. */ }
  }
  const data = { sourceFingerprint: fingerprint, presetVersion: AUDIO_PRESET_VERSION, status: 'queued', attempts: 0,
    leaseToken: null, leaseExpiresAt: null, lastError: null }
  for (let attempt = 0; attempt < 4; attempt++) {
    // Empty-update upsert initializes the unique row without resetting another
    // request's work. CAS below avoids SQLite read-then-write transaction locks.
    const job = await databaseWrite(() => prisma.audioEnhancementJob.upsert({ where: { lessonId }, update: {}, create: { lessonId, ...data } }))
    if (job?.sourceFingerprint === fingerprint && job.presetVersion === AUDIO_PRESET_VERSION) {
      if (['queued', 'processing'].includes(job.status)) return
      if (job.status === 'ready' && job.outputFile === readyFile) return
      // A concurrent worker just published a result after our initial read.
      if (job.status === 'ready' && job.outputFile !== lesson.audioEnhancementJob?.outputFile) return
    }
    const updated = await databaseWrite(() => prisma.audioEnhancementJob.updateMany({
      where: { lessonId, status: job.status, sourceFingerprint: job.sourceFingerprint, presetVersion: job.presetVersion, updatedAt: job.updatedAt,
        lesson: { filePath: lesson.filePath, type: 'VIDEO', module: { course: { hidden: false } } } }, data,
    }))
    if (updated.count) return
  }
  throw new LessonMaterialError('La lezione è cambiata durante la richiesta. Riprova.', 409)
}

export async function claimAudioEnhancementJob() {
  const now = new Date()
  await databaseWrite(() => prisma.audioEnhancementJob.updateMany({
    where: { status: 'processing', leaseExpiresAt: { lte: now }, attempts: { gte: MAX_ATTEMPTS } },
    data: { status: 'failed', leaseToken: null, leaseExpiresAt: null, lastError: 'Elaborazione interrotta più volte. Puoi riprovare.' },
  }))
  await databaseWrite(() => prisma.audioEnhancementJob.updateMany({
    where: { status: 'processing', leaseExpiresAt: { lte: now }, attempts: { lt: MAX_ATTEMPTS } },
    data: { status: 'queued', leaseToken: null, leaseExpiresAt: null },
  }))
  const candidate = await prisma.audioEnhancementJob.findFirst({ where: { status: 'queued' }, orderBy: { createdAt: 'asc' } })
  if (!candidate) return null
  const token = randomUUID()
  const claimed = await databaseWrite(() => prisma.audioEnhancementJob.updateMany({
    where: { lessonId: candidate.lessonId, status: 'queued', sourceFingerprint: candidate.sourceFingerprint, presetVersion: candidate.presetVersion },
    data: { status: 'processing', attempts: { increment: 1 }, leaseToken: token, leaseExpiresAt: new Date(Date.now() + LEASE_MS), lastError: null },
  }))
  if (!claimed.count) return null
  return prisma.audioEnhancementJob.findFirst({ where: { lessonId: candidate.lessonId, leaseToken: token } })
}

export async function processNextAudioEnhancement(options: { signal?: AbortSignal; enhance?: typeof enhanceVideoAudio } = {}): Promise<boolean> {
  const job = await claimAudioEnhancementJob()
  if (!job) return false
  const controller = new AbortController()
  const abort = () => controller.abort(options.signal?.reason)
  options.signal?.addEventListener('abort', abort, { once: true })
  if (options.signal?.aborted) abort()
  const configuredTimeout = Number(process.env.AUDIO_ENHANCEMENT_TIMEOUT_MS || 6 * 60 * 60_000)
  const timeout = setTimeout(() => controller.abort(new Error('Elaborazione audio troppo lunga. Riprova.')),
    Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : 6 * 60 * 60_000)
  let renewedAt = Date.now(), renewing = false
  const heartbeat = setInterval(async () => {
    if (renewing) return
    renewing = true
    try {
      const result = await databaseWrite(() => prisma.audioEnhancementJob.updateMany({
        where: { lessonId: job.lessonId, leaseToken: job.leaseToken, status: 'processing' },
        data: { leaseExpiresAt: new Date(Date.now() + LEASE_MS) },
      }))
      if (!result.count) controller.abort(new Error('Il lavoro audio è stato sostituito.'))
      else renewedAt = Date.now()
    } catch (error) {
      console.error('Audio enhancement heartbeat:', error)
      if (Date.now() - renewedAt > LEASE_MS - HEARTBEAT_MS) controller.abort(new Error('Prenotazione del lavoro scaduta.'))
    } finally { renewing = false }
  }, HEARTBEAT_MS)
  let directory: string | undefined, published: string | undefined
  let committed = false
  try {
    controller.signal.throwIfAborted()
    const lesson = await lessonContext(job.lessonId)
    const before = await sourceVersion(lesson)
    if (before.fingerprint !== job.sourceFingerprint || job.presetVersion !== AUDIO_PRESET_VERSION) {
      throw new Error('Il video o il preset è cambiato. Genera una nuova traccia audio.')
    }
    const root = enhancedAudioDirectory()
    await mkdir(root, { recursive: true })
    directory = await mkdtemp(join(root, '.work-'))
    const { videoName, originalName, ...result } = await (options.enhance || enhanceVideoAudio)(before.path, directory, controller.signal)
    controller.signal.throwIfAborted()
    if ((await sourceVersion(lesson)).fingerprint !== before.fingerprint) throw new Error('Il video è cambiato durante l’elaborazione. Riprova.')
    const name = randomUUID()
    const destination = join(root, name)
    // Reserve our own empty directory exclusively, then publish video + backup
    // together in a single same-filesystem rename. No existing result is replaced.
    await mkdir(destination)
    published = destination
    await rename(directory, published)
    directory = undefined
    committed = await databaseWrite(() => prisma.$transaction(async tx => {
      const current = await tx.lesson.findFirst({ where: {
        id: lesson.id, filePath: lesson.filePath, module: { course: { hidden: false } },
      } })
      if (!current) throw new Error('La lezione è cambiata durante l’elaborazione. Riprova.')
      const updated = await tx.audioEnhancementJob.updateMany({
        where: { lessonId: job.lessonId, leaseToken: job.leaseToken, sourceFingerprint: before.fingerprint,
          presetVersion: AUDIO_PRESET_VERSION, status: 'processing', leaseExpiresAt: { gt: new Date() } },
        data: { ...result, status: 'ready', outputFile: `${name}/${videoName}`, originalAudioFile: `${name}/${originalName}`,
          generatedAt: new Date(), leaseToken: null, leaseExpiresAt: null, lastError: null },
      })
      return updated.count > 0
    }))
    if (committed && job.outputFile && FILE_NAME.test(job.outputFile)) {
      await rm(join(root, dirname(job.outputFile)), { recursive: true, force: true }).catch(error => console.warn('Old enhanced audio cleanup:', error))
    }
  } catch (error) {
    console.error(`Audio enhancement ${job.lessonId}:`, error)
    const stopped = options.signal?.aborted
    await databaseWrite(() => prisma.audioEnhancementJob.updateMany({
      where: { lessonId: job.lessonId, leaseToken: job.leaseToken, status: 'processing' },
      data: { status: stopped ? 'queued' : 'failed', leaseToken: null, leaseExpiresAt: null,
        lastError: stopped ? null : audioEnhancementError(error).slice(0, 1500), ...(stopped ? { attempts: { decrement: 1 } } : {}) },
    }))
  } finally {
    clearInterval(heartbeat)
    clearTimeout(timeout)
    options.signal?.removeEventListener('abort', abort)
    if (published && !committed) await rm(published, { recursive: true, force: true })
    if (directory) await rm(directory, { recursive: true, force: true })
  }
  return true
}

/** Collect abandoned partial files and results of deleted lessons after 24h. */
export async function cleanupEnhancedAudioFiles() {
  const root = enhancedAudioDirectory()
  let names: string[]
  try { names = await readdir(root) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  const referenced = new Set((await prisma.audioEnhancementJob.findMany({ select: { outputFile: true } })).map(job => job.outputFile && dirname(job.outputFile)))
  for (const name of names) {
    if ((!RESULT_DIRECTORY.test(name) && !/^\.work-[a-zA-Z0-9]+$/.test(name)) || referenced.has(name)) continue
    const path = join(root, name)
    try {
      if ((await stat(path)).mtimeMs < Date.now() - 24 * 60 * 60_000) await rm(path, { recursive: true, force: true })
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }
}
