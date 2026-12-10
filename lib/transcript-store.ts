import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { prisma } from '@/lib/prisma'
import { getCoursesRootPath } from '@/lib/course-settings'
import { databaseWrite } from '@/lib/background-jobs'
import { hashMedia, mediaFingerprint, resolveMediaPath, transcribeMedia } from '@/lib/transcription'
import {
  normalizeTranscriptSegments, validatePortableTranscriptRecord,
  type PortableTranscriptRecord, type TranscriptionLanguage, type TranscriptionResult,
} from '@/lib/transcript-format'

const LANGUAGES = ['auto', 'en', 'fr', 'it'] as const
const MAX_ATTEMPTS = 3
const LEASE_MS = 5 * 60_000
const HEARTBEAT_MS = 30_000

export const transcriptionModel = () => process.env.WHISPER_MODEL?.trim() || 'ggml-base.bin'
export const transcriptionEnabled = () => process.env.TRANSCRIPTION_ENABLED !== 'false' && Boolean(process.env.WHISPER_URL?.trim())

export async function initializeTranscriptionQueue() {
  if (!transcriptionEnabled()) return null
  return databaseWrite(() => prisma.setting.upsert({
    where: { key: 'transcriptionQueueSince' }, update: {},
    create: { key: 'transcriptionQueueSince', value: new Date().toISOString() },
  }))
}

function language(value: string): TranscriptionLanguage {
  if (!(LANGUAGES as readonly string[]).includes(value)) throw new Error('Choose Auto, English, French, or Italian.')
  return value as TranscriptionLanguage
}

async function lessonContext(lessonId: string) {
  return prisma.lesson.findUnique({ where: { id: lessonId }, include: {
    module: { include: { course: true } }, transcript: true, transcriptionJob: true,
  } })
}

export async function queueLessonTranscription(lessonId: string, options: { force?: boolean; created?: boolean; expectedLeaseToken?: string | null } = {}): Promise<boolean> {
  if (!transcriptionEnabled()) return false
  const lesson = await lessonContext(lessonId)
  if (!lesson || !['VIDEO', 'AUDIO'].includes(lesson.type)) return false
  const requestedLanguage = language(lesson.module.course.transcriptionLanguage)
  const model = transcriptionModel()
  const path = await resolveMediaPath(await getCoursesRootPath(), lesson.filePath)
  const fingerprint = await mediaFingerprint(path, lesson.filePath, requestedLanguage, model)
  return databaseWrite(() => prisma.$transaction(async tx => {
    const current = await tx.lesson.findUnique({ where: { id: lessonId }, include: {
      transcript: true, transcriptionJob: true, module: { include: { course: true } },
    } })
    if (!current || current.filePath !== lesson.filePath || current.module.course.transcriptionLanguage !== requestedLanguage) return false
    const job = current.transcriptionJob
    if (options.expectedLeaseToken !== undefined && job?.leaseToken !== options.expectedLeaseToken) return false
    if (!options.force && current.transcript) {
      const savedFingerprint = await mediaFingerprint(path, current.filePath, requestedLanguage, current.transcript.model)
      if (current.transcript.sourceFingerprint === savedFingerprint) {
        // Imported results retain their own model; only explicit regeneration replaces fresh content.
        if (job && job.sourceFingerprint !== fingerprint) await tx.transcriptionJob.delete({ where: { lessonId } })
        return false
      }
    }
    if (job?.sourceFingerprint === fingerprint && ['queued', 'processing'].includes(job.status)) return true
    if (!options.force && job?.sourceFingerprint === fingerprint && job.status === 'failed') return false
    // Existing library is generated on the laptop; newly imported lessons still queue immediately.
    const since = await tx.setting.findUnique({ where: { key: 'transcriptionQueueSince' } })
    const newlyImported = options.created || Boolean(since && current.createdAt.getTime() >= Date.parse(since.value))
    if (!options.force && !newlyImported && !current.transcript && !job && process.env.TRANSCRIPTION_BACKFILL_EXISTING !== 'true') return false
    const data = { sourceFingerprint: fingerprint, requestedLanguage, model, status: 'queued', attempts: 0,
      availableAt: new Date(), leaseToken: null, leaseExpiresAt: null, lastError: null }
    await tx.transcriptionJob.upsert({ where: { lessonId }, create: { lessonId, ...data }, update: data })
    return true
  }))
}

export async function getTranscriptView(lessonId: string) {
  const lesson = await lessonContext(lessonId)
  if (!lesson) return null
  let fingerprint: string | null = null
  let savedFingerprint: string | null = null
  let sourceError: string | null = null
  try {
    const path = await resolveMediaPath(await getCoursesRootPath(), lesson.filePath)
    fingerprint = await mediaFingerprint(path, lesson.filePath, language(lesson.module.course.transcriptionLanguage), transcriptionModel())
    if (lesson.transcript) savedFingerprint = await mediaFingerprint(path, lesson.filePath, language(lesson.module.course.transcriptionLanguage), lesson.transcript.model)
  } catch { sourceError = 'The lesson media is unavailable.' }
  const transcript = lesson.transcript
  const stale = Boolean(transcript && transcript.sourceFingerprint !== savedFingerprint)
  const job = lesson.transcriptionJob?.sourceFingerprint === fingerprint ? lesson.transcriptionJob : null
  const current = transcript && !stale ? transcript : null
  let status: 'not_generated' | 'queued' | 'processing' | 'failed' | 'ready' | 'no_speech' | 'needs_language' = 'not_generated'
  if (current) status = current.outcome === 'no_speech' ? 'no_speech' : 'ready'
  if (job && ['queued', 'processing', 'failed'].includes(job.status)) status = job.status as 'queued' | 'processing' | 'failed'
  if (job?.status === 'failed' && job.lastError?.startsWith('NEEDS_LANGUAGE:')) status = 'needs_language'
  return {
    status, text: transcript?.text || '',
    segments: transcript ? normalizeTranscriptSegments(JSON.parse(transcript.segmentsJson), transcript.duration) : [],
    language: transcript?.language || null, generatedAt: transcript?.generatedAt.toISOString() || null,
    stale, error: sourceError || job?.lastError?.replace(/^NEEDS_LANGUAGE:\s*/, '') || null,
    subtitleUrl: current?.outcome === 'ready' ? `/api/lesson/${encodeURIComponent(lessonId)}/transcript/subtitles.vtt?v=${current.generatedAt.getTime()}` : null,
  }
}

export async function setCourseTranscriptionLanguage(courseId: string, value: TranscriptionLanguage) {
  const selected = language(value)
  await databaseWrite(() => prisma.course.update({ where: { id: courseId }, data: { transcriptionLanguage: selected } }))
  const lessons = await prisma.lesson.findMany({ where: { module: { courseId }, type: { in: ['VIDEO', 'AUDIO'] } }, select: { id: true } })
  let queued = 0
  const unavailable: string[] = []
  for (const lesson of lessons) {
    try { if (await queueLessonTranscription(lesson.id)) queued++ }
    catch (error) {
      unavailable.push(lesson.id)
      console.warn(`Could not queue transcription for ${lesson.id}:`, error)
    }
  }
  return { queued, unavailable }
}

export async function claimTranscriptionJob() {
  const now = new Date()
  await databaseWrite(() => prisma.transcriptionJob.updateMany({
    where: { status: 'processing', leaseExpiresAt: { lte: now }, attempts: { gte: MAX_ATTEMPTS } },
    data: { status: 'failed', leaseToken: null, leaseExpiresAt: null, lastError: 'Processing was interrupted repeatedly. Retry this lesson.' },
  }))
  await databaseWrite(() => prisma.transcriptionJob.updateMany({
    where: { status: 'processing', leaseExpiresAt: { lte: now }, attempts: { lt: MAX_ATTEMPTS } },
    data: { status: 'queued', leaseToken: null, leaseExpiresAt: null, availableAt: now },
  }))
  const candidate = await prisma.transcriptionJob.findFirst({
    where: { status: 'queued', availableAt: { lte: now }, attempts: { lt: MAX_ATTEMPTS } }, orderBy: { createdAt: 'asc' },
  })
  if (!candidate) return null
  const token = randomUUID()
  const claimed = await databaseWrite(() => prisma.transcriptionJob.updateMany({
    where: { lessonId: candidate.lessonId, status: 'queued', sourceFingerprint: candidate.sourceFingerprint, availableAt: { lte: now } },
    data: { status: 'processing', attempts: { increment: 1 }, leaseToken: token, leaseExpiresAt: new Date(Date.now() + LEASE_MS), lastError: null },
  }))
  if (!claimed.count) return null
  return prisma.transcriptionJob.findFirst({ where: { lessonId: candidate.lessonId, leaseToken: token } })
}

export async function processNextTranscription(options: {
  signal?: AbortSignal
  transcribe?: typeof transcribeMedia
} = {}): Promise<boolean> {
  const job = await claimTranscriptionJob()
  if (!job) return false
  const controller = new AbortController()
  const abort = () => controller.abort(options.signal?.reason)
  if (options.signal?.aborted) abort()
  options.signal?.addEventListener('abort', abort, { once: true })
  let renewing = false
  let renewedAt = Date.now()
  const heartbeat = setInterval(async () => {
    if (renewing) return
    renewing = true
    try {
      const renewed = await databaseWrite(() => prisma.transcriptionJob.updateMany({
        where: { lessonId: job.lessonId, leaseToken: job.leaseToken, status: 'processing' },
        data: { leaseExpiresAt: new Date(Date.now() + LEASE_MS) },
      }))
      if (!renewed.count) controller.abort(new Error('The job was superseded.'))
      else renewedAt = Date.now()
    } catch (error) {
      console.error('Transcription heartbeat:', error)
      if (Date.now() - renewedAt > LEASE_MS - HEARTBEAT_MS) controller.abort(new Error('The job lease expired.'))
    } finally { renewing = false }
  }, HEARTBEAT_MS)
  try {
    const lesson = await lessonContext(job.lessonId)
    if (!lesson) return true
    const path = await resolveMediaPath(await getCoursesRootPath(), lesson.filePath)
    const before = await mediaFingerprint(path, lesson.filePath, language(job.requestedLanguage), job.model)
    if (before !== job.sourceFingerprint || lesson.module.course.transcriptionLanguage !== job.requestedLanguage || job.model !== transcriptionModel()) {
      await queueLessonTranscription(job.lessonId, { force: true, expectedLeaseToken: job.leaseToken })
      return true
    }
    const mediaSha256 = await hashMedia(path, controller.signal)
    const mediaBytes = (await stat(path)).size
    const result = await (options.transcribe || transcribeMedia)(path, {
      language: language(job.requestedLanguage), whisperUrl: process.env.WHISPER_URL!, model: job.model, signal: controller.signal,
    })
    const after = await mediaFingerprint(path, lesson.filePath, language(job.requestedLanguage), job.model)
    if (before !== after) {
      await queueLessonTranscription(job.lessonId, { force: true, expectedLeaseToken: job.leaseToken })
      return true
    }
    await databaseWrite(() => prisma.$transaction(async tx => {
      // Claim the commit before touching content; a laptop import or language change invalidates this token.
      const updated = await tx.transcriptionJob.updateMany({
        where: { lessonId: job.lessonId, leaseToken: job.leaseToken, sourceFingerprint: before, status: 'processing', leaseExpiresAt: { gt: new Date() } },
        data: { status: 'completed', leaseToken: null, leaseExpiresAt: null, lastError: null },
      })
      if (!updated.count) return
      const data = transcriptData(result, before, mediaSha256, mediaBytes, new Date())
      await tx.lessonTranscript.upsert({ where: { lessonId: job.lessonId }, create: { lessonId: job.lessonId, ...data }, update: data })
    }))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const stopped = options.signal?.aborted
    const permanent = message.startsWith('NEEDS_LANGUAGE:')
    await databaseWrite(() => prisma.transcriptionJob.updateMany({
      where: { lessonId: job.lessonId, leaseToken: job.leaseToken, status: 'processing' },
      data: {
        status: !stopped && (permanent || job.attempts >= MAX_ATTEMPTS) ? 'failed' : 'queued',
        availableAt: new Date(Date.now() + (stopped ? 0 : job.attempts === 1 ? 60_000 : 300_000)),
        leaseToken: null, leaseExpiresAt: null, lastError: stopped ? null : message.slice(0, 1500),
        ...(stopped ? { attempts: { decrement: 1 } } : {}),
      },
    }))
  } finally {
    clearInterval(heartbeat)
    options.signal?.removeEventListener('abort', abort)
  }
  return true
}

function transcriptData(result: TranscriptionResult, fingerprint: string, hash: string, bytes: number, generatedAt: Date) {
  const segments = normalizeTranscriptSegments(result.segments, result.duration)
  return {
    text: result.outcome === 'no_speech' ? '' : result.text,
    segmentsJson: JSON.stringify(segments), language: result.language, requestedLanguage: result.requestedLanguage,
    model: result.model, duration: result.duration, outcome: result.outcome,
    sourceFingerprint: fingerprint, mediaSha256: hash, mediaBytes: bytes, generatedAt,
  }
}

/** Portable identity never depends on a machine's lesson IDs, paths, or mtimes. */
export async function importTranscriptBundleRecord(input: PortableTranscriptRecord, options: { dryRun?: boolean; replace?: boolean } = {}) {
  const record = validatePortableTranscriptRecord(input)
  const root = await getCoursesRootPath()
  const lessons = await prisma.lesson.findMany({ where: { type: { in: ['VIDEO', 'AUDIO'] } }, select: {
    id: true, filePath: true, module: { select: { course: { select: { transcriptionLanguage: true } } } },
  } })
  const hinted = lessons.filter(lesson => lesson.filePath === record.relativePathHint)
  const remaining = lessons.filter(lesson => lesson.filePath !== record.relativePathHint)
  const matches: typeof lessons = []
  const checked = new Map<string, string>()
  for (const lesson of [...hinted, ...remaining]) {
    try {
      const path = await resolveMediaPath(root, lesson.filePath)
      const info = await stat(path)
      if (info.size !== record.mediaBytes) continue
      const cacheKey = `${path}:${info.size}:${info.mtimeMs}`
      const hash = checked.get(cacheKey) || await hashMedia(path)
      checked.set(cacheKey, hash)
      if (hash === record.mediaSha256) matches.push(lesson)
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code || '')) continue
      throw error
    }
  }
  const summary = { imported: 0, skipped: 0, unmatched: matches.length ? 0 : 1, matched: matches.length, dryRun: Boolean(options.dryRun) }
  for (const lesson of matches) {
    // Load content only after a hash match, rather than re-reading the saved corpus for every bundle line.
    const existing = await prisma.lessonTranscript.findUnique({ where: { lessonId: lesson.id } })
    const identical = existing?.mediaSha256 === record.mediaSha256 && existing.requestedLanguage === record.requestedLanguage &&
      existing.language === record.language && existing.model === record.model && existing.text === record.text &&
      existing.segmentsJson === JSON.stringify(record.segments) && existing.outcome === record.outcome
    if (!identical && existing && !options.replace) { summary.skipped++; continue }
    if (lesson.module.course.transcriptionLanguage !== record.requestedLanguage) {
      throw new Error(`Course language is ${lesson.module.course.transcriptionLanguage}; set it to ${record.requestedLanguage} before importing this bundle.`)
    }
    const path = await resolveMediaPath(root, lesson.filePath)
    const before = await mediaFingerprint(path, lesson.filePath, record.requestedLanguage, record.model)
    if (identical && existing?.sourceFingerprint === before) { summary.skipped++; continue }
    if (options.dryRun) {
      if (identical) summary.skipped++
      else summary.imported++
      continue
    }
    // Check the file again after hashing; never attach a result to a replacement media file.
    const hash = await hashMedia(path)
    if (hash !== record.mediaSha256 || (await stat(path)).size !== record.mediaBytes) throw new Error('Media changed during transcript import.')
    const after = await mediaFingerprint(path, lesson.filePath, record.requestedLanguage, record.model)
    if (before !== after) throw new Error('Media changed during transcript import.')
    const accepted = await databaseWrite(() => prisma.$transaction(async tx => {
      const current = await tx.lesson.findUnique({ where: { id: lesson.id }, include: { transcript: true, module: { include: { course: true } } } })
      if (!current || current.filePath !== lesson.filePath) throw new Error('Lesson changed during transcript import.')
      const same = current.transcript && current.transcript.mediaSha256 === record.mediaSha256 &&
        current.transcript.requestedLanguage === record.requestedLanguage && current.transcript.language === record.language &&
        current.transcript.model === record.model && current.transcript.text === record.text &&
        current.transcript.segmentsJson === JSON.stringify(record.segments) && current.transcript.outcome === record.outcome
      if (current.transcript && !same && !options.replace) return false
      const configured = current.module.course.transcriptionLanguage
      if (configured !== record.requestedLanguage) throw new Error(`Course language is ${configured}; set it to ${record.requestedLanguage} before importing this bundle.`)
      const data = transcriptData(record, after, record.mediaSha256, record.mediaBytes, new Date(record.generatedAt))
      await tx.lessonTranscript.upsert({ where: { lessonId: lesson.id }, create: { lessonId: lesson.id, ...data }, update: data })
      // Deleting the lease prevents a late worker from replacing imported content.
      await tx.transcriptionJob.deleteMany({ where: { lessonId: lesson.id } })
      return true
    }))
    if (accepted && !identical) summary.imported++
    else summary.skipped++
  }
  return summary
}
