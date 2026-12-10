#!/usr/bin/env node
/** Laptop batch/benchmark tooling does not require an OfflineAcademy database. */
import { createInterface } from 'node:readline'
import { createReadStream } from 'node:fs'
import { appendFile, mkdir, open, readFile, readdir, realpath, stat, truncate, writeFile, rename } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import { discoverCourseLayout } from '../lib/course-layout'
import { getLessonType, getMimeType } from '../lib/utils'
import { hashMedia, mediaFingerprint, probeMediaDuration, resolveMediaPath, transcribeMedia } from '../lib/transcription'
import { isTranscriptionLanguage, validatePortableTranscriptRecord, type PortableTranscriptRecord, type TranscriptionLanguage } from '../lib/transcript-format'

const HELP = `OfflineAcademy transcripts

batch --courses-root PATH [--course NAME ...] --language auto|en|fr|it
      --whisper-url URL --output FILE.jsonl [--model ggml-base.bin] [--resume]
benchmark --courses-root PATH [--course NAME ... | --file RELATIVE_PATH ...]
          --language auto|en|fr|it --whisper-url URL [--offset 600] [--duration 300]
          [--model ggml-base.bin] [--output benchmark.json]
import --input FILE.jsonl [--dry-run] [--replace]

Use a laptop-local Whisper URL for laptop processing. Courses are read-only.
Batch output identifies original media by SHA-256; benchmark excerpts are not importable.
Import requires the Pi's DATABASE_URL and configured course directory.
`

type Args = { command: string; values: Map<string, string[]>; flags: Set<string> }
function parse(argv: string[]): Args {
  const [command = 'help', ...rest] = argv
  const values = new Map<string, string[]>(), flags = new Set<string>()
  const boolean = new Set(['resume', 'dry-run', 'replace', 'help'])
  const allowed = new Set(['courses-root', 'course', 'file', 'language', 'whisper-url', 'model', 'output', 'input', 'offset', 'duration'])
  for (let index = 0; index < rest.length; index++) {
    const token = rest[index]
    if (!token.startsWith('--')) throw new Error(`Unexpected argument: ${token}`)
    const key = token.slice(2)
    if (boolean.has(key)) { flags.add(key); continue }
    if (!allowed.has(key)) throw new Error(`Unknown option: ${token}`)
    const value = rest[++index]
    if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for ${token}`)
    values.set(key, [...values.get(key) || [], value])
  }
  return { command, values, flags }
}

function one(args: Args, key: string, fallback?: string): string {
  const values = args.values.get(key)
  if (values && values.length > 1) throw new Error(`Use --${key} only once`)
  const value = values?.[0] ?? fallback
  if (!value?.trim()) throw new Error(`--${key} is required`)
  return value
}

function language(args: Args): TranscriptionLanguage {
  const value = one(args, 'language', 'auto')
  if (!isTranscriptionLanguage(value)) throw new Error('--language must be auto, en, fr, or it')
  return value
}

async function* bundleRecords(path: string): AsyncGenerator<PortableTranscriptRecord> {
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity })
  let number = 0
  for await (const line of lines) {
    number++
    if (!line.trim()) continue
    try { yield validatePortableTranscriptRecord(JSON.parse(line)) }
    catch (error) { throw new Error(`${path}:${number}: ${(error as Error).message}`) }
  }
}

async function discover(args: Args): Promise<{ root: string; files: string[] }> {
  const root = await realpath(resolve(one(args, 'courses-root', process.env.COURSES_ROOT)))
  const selectedFiles = args.values.get('file')
  if (selectedFiles?.length) {
    const files = Array.from(new Set(selectedFiles))
    for (const file of files) {
      await resolveMediaPath(root, file)
      if (!['VIDEO', 'AUDIO'].includes(getLessonType(getMimeType(file)))) throw new Error(`Not an audio/video lesson: ${file}`)
    }
    return { root, files }
  }
  const entries = await readdir(root, { withFileTypes: true })
  const names = entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name)
  const requested = args.values.get('course')
  for (const name of requested || []) if (!names.includes(name)) throw new Error(`Course directory not found: ${name}`)
  const courses = requested ? Array.from(new Set(requested)) : names.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  const files = new Set<string>()
  for (const course of courses) {
    const layout = await discoverCourseLayout(resolve(root, course))
    for (const module of layout.modules) for (const lesson of module.lessons) {
      if (!['VIDEO', 'AUDIO'].includes(getLessonType(getMimeType(lesson.filePath)))) continue
      const hint = relative(root, lesson.filePath).split(sep).join('/')
      await resolveMediaPath(root, hint)
      files.add(hint)
    }
  }
  if (!files.size) throw new Error('No video/audio lessons found in the selected courses')
  return { root, files: Array.from(files) }
}

function recordKey(record: Pick<PortableTranscriptRecord, 'mediaSha256' | 'requestedLanguage' | 'model'>) {
  return `${record.mediaSha256}:${record.requestedLanguage}:${record.model}`
}

/** Resume repairs only a truncated final write, never corrupt complete records. */
async function prepareOutput(output: string, resume: boolean): Promise<Set<string>> {
  await mkdir(dirname(output), { recursive: true })
  const completed = new Set<string>()
  try {
    const handle = await open(output, 'wx'); await handle.close()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    if (!resume) throw new Error(`${output} already exists; use --resume or choose another output`)
    const buffer = await readFile(output)
    if (buffer.length && buffer[buffer.length - 1] !== 10) {
      const completeEnd = buffer.lastIndexOf(10) + 1
      const tail = buffer.subarray(completeEnd).toString('utf8')
      try { validatePortableTranscriptRecord(JSON.parse(tail)); await appendFile(output, '\n') }
      catch { await truncate(output, completeEnd); console.error('Removed an interrupted final bundle line; its lesson will be retried.') }
    }
  }
  for await (const record of bundleRecords(output)) completed.add(recordKey(record))
  return completed
}

type HashCache = Record<string, { size: number; mtimeMs: number; sha256: string }>
async function batch(args: Args, signal: AbortSignal) {
  if (args.values.has('offset') || args.values.has('duration')) throw new Error('Excerpts are supported only by benchmark, not portable batch output')
  const { root, files } = await discover(args)
  const requestedLanguage = language(args), model = one(args, 'model', process.env.WHISPER_MODEL || 'ggml-base.bin')
  const whisperUrl = one(args, 'whisper-url', process.env.WHISPER_URL)
  const output = resolve(one(args, 'output'))
  const completed = await prepareOutput(output, args.flags.has('resume'))
  const cachePath = `${output}.hashes.json`
  let cache: HashCache = {}
  try { const data = JSON.parse(await readFile(cachePath, 'utf8')); if (data && typeof data === 'object' && !Array.isArray(data)) cache = data }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error }
  let saved = 0, skipped = 0, failed = 0
  for (const hint of files) {
    signal.throwIfAborted()
    try {
      const path = await resolveMediaPath(root, hint)
      const before = await stat(path)
      const fingerprint = await mediaFingerprint(path, hint, requestedLanguage, model)
      const known = cache[path]
      const sha256 = known && known.size === before.size && known.mtimeMs === before.mtimeMs && /^[a-f\d]{64}$/.test(known.sha256)
        ? known.sha256 : await hashMedia(path, signal)
      cache[path] = { size: before.size, mtimeMs: before.mtimeMs, sha256 }
      const cacheTemp = `${cachePath}.${process.pid}.tmp`
      await writeFile(cacheTemp, JSON.stringify(cache)); await rename(cacheTemp, cachePath)
      if (fingerprint !== await mediaFingerprint(path, hint, requestedLanguage, model)) throw new Error('Media changed while calculating its identity; retry after the download completes')
      if (completed.has(recordKey({ mediaSha256: sha256, requestedLanguage, model }))) {
        skipped++; console.log(JSON.stringify({ status: 'skipped', file: hint })); continue
      }
      console.log(JSON.stringify({ status: 'processing', file: hint }))
      const started = performance.now()
      const result = await transcribeMedia(path, { language: requestedLanguage, model, whisperUrl, signal })
      if (fingerprint !== await mediaFingerprint(path, hint, requestedLanguage, model)) throw new Error('Media changed during transcription; retry after the download completes')
      const record: PortableTranscriptRecord = validatePortableTranscriptRecord({
        format: 'offlineacademy.transcript', version: 1, task: 'transcribe',
        mediaSha256: sha256, mediaBytes: before.size, relativePathHint: hint,
        ...result, generatedAt: new Date().toISOString(),
      })
      await appendFile(output, JSON.stringify(record) + '\n')
      completed.add(recordKey(record)); saved++
      console.log(JSON.stringify({ status: result.outcome, file: hint, audioSeconds: result.duration, processingSeconds: Number(((performance.now() - started) / 1000).toFixed(2)) }))
    } catch (error) {
      if (signal.aborted) throw error
      failed++; console.error(JSON.stringify({ status: 'failed', file: hint, error: (error as Error).message }))
    }
  }
  console.log(JSON.stringify({ output, saved, skipped, failed }))
  if (failed) process.exitCode = 1
}

async function benchmark(args: Args, signal: AbortSignal) {
  if (!args.values.has('file') && !args.values.has('course')) throw new Error('Select benchmark inputs with --file or --course')
  const { root, files } = await discover(args)
  const requestedLanguage = language(args), model = one(args, 'model', process.env.WHISPER_MODEL || 'ggml-base.bin')
  const whisperUrl = one(args, 'whisper-url', process.env.WHISPER_URL)
  const offsetSeconds = Number(one(args, 'offset', '600')), durationSeconds = Number(one(args, 'duration', '300'))
  const results: unknown[] = []
  for (const hint of files) {
    signal.throwIfAborted()
    const path = await resolveMediaPath(root, hint)
    const sourceDuration = await probeMediaDuration(path, signal)
    const started = performance.now()
    const result = await transcribeMedia(path, { language: requestedLanguage, model, whisperUrl, signal, offsetSeconds, durationSeconds })
    const seconds = (performance.now() - started) / 1000
    const row = { file: hint, requestedLanguage, language: result.language, model, offsetSeconds, audioSeconds: result.duration, fullSourceDuration: sourceDuration, processingSeconds: Number(seconds.toFixed(2)), realTimeFactor: Number((seconds / result.duration).toFixed(4)), estimatedFullProcessingSeconds: Number((seconds / result.duration * sourceDuration).toFixed(2)), outcome: result.outcome }
    results.push({ ...row, text: result.text, segments: result.segments }); console.log(JSON.stringify(row))
  }
  const output = args.values.get('output')?.[0]
  if (output) {
    await mkdir(dirname(resolve(output)), { recursive: true })
    const handle = await open(resolve(output), 'wx')
    try { await handle.writeFile(JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2) + '\n') }
    finally { await handle.close() }
  }
}

async function importBundle(args: Args) {
  const input = resolve(one(args, 'input'))
  const { importTranscriptBundleRecord } = await import('../lib/transcript-store')
  const { prisma } = await import('../lib/prisma')
  try {
    const counts: Record<string, number> = {}
    for await (const record of bundleRecords(input)) {
      const result = await importTranscriptBundleRecord(record, { dryRun: args.flags.has('dry-run'), replace: args.flags.has('replace') })
      console.log(JSON.stringify({ file: record.relativePathHint, result }))
      if (typeof result === 'object' && result) {
        for (const key of ['imported', 'skipped', 'unmatched', 'matched']) {
          if (key in result && typeof (result as Record<string, unknown>)[key] === 'number') counts[key] = (counts[key] || 0) + Number((result as Record<string, unknown>)[key])
        }
      }
    }
    console.log(JSON.stringify({ input, dryRun: args.flags.has('dry-run'), counts }))
    if (counts.unmatched) process.exitCode = 1
  } finally {
    // Database code is intentionally loaded only for this subcommand.
    await prisma.$disconnect()
  }
}

async function main() {
  const args = parse(process.argv.slice(2))
  if (args.command === 'help' || args.command === '--help' || args.flags.has('help')) { console.log(HELP); return }
  const controller = new AbortController()
  const stop = () => controller.abort(new Error('Interrupted'))
  process.once('SIGINT', stop); process.once('SIGTERM', stop)
  try {
    if (args.command === 'batch') await batch(args, controller.signal)
    else if (args.command === 'benchmark') await benchmark(args, controller.signal)
    else if (args.command === 'import') await importBundle(args)
    else throw new Error(`Unknown command: ${args.command}\n${HELP}`)
  } finally { process.off('SIGINT', stop); process.off('SIGTERM', stop) }
}

main().catch(error => { console.error((error as Error).message); process.exitCode = 1 })
