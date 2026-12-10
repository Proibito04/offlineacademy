import { runMediaProcess as run } from './media-process'
import { isLessonUploadPath, resolveLessonUpload } from './lesson-upload-storage'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { request as httpRequest, type ClientRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Readable, pipeline } from 'node:stream'
import {
  isTranscriptionLanguage, normalizeTranscriptLanguage, normalizeTranscriptSegments,
  type TranscriptionLanguage, type TranscriptionResult,
} from './transcript-format'

export async function resolveMediaPath(coursesRoot: string, relativePath: string): Promise<string> {
  if (isLessonUploadPath(relativePath)) return resolveLessonUpload(relativePath)
  if (!relativePath || isAbsolute(relativePath) || relativePath.includes('\0')) throw new Error('Media path must be relative to the course library')
  const root = await realpath(resolve(coursesRoot))
  const requested = resolve(root, relativePath)
  const check = (candidate: string) => {
    const rel = relative(root, candidate)
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('Media path escapes the course library')
  }
  check(requested)
  const actual = await realpath(requested)
  check(actual)
  if (!(await stat(actual)).isFile()) throw new Error('Media is not a regular file')
  return actual
}

export async function mediaFingerprint(filePath: string, relativePath: string, language: TranscriptionLanguage, model: string): Promise<string> {
  const info = await stat(filePath)
  return createHash('sha256').update(JSON.stringify([relativePath, info.size, info.mtimeMs, language, model])).digest('hex')
}

export async function hashMedia(filePath: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath, { signal })) hash.update(chunk)
  return hash.digest('hex')
}

export interface TranscribeMediaOptions {
  language: TranscriptionLanguage
  whisperUrl: string
  model: string
  signal?: AbortSignal
  offsetSeconds?: number
  durationSeconds?: number
}

export async function probeMediaDuration(filePath: string, signal?: AbortSignal): Promise<number> {
  const probe = await run(process.env.FFPROBE_PATH || 'ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath], signal)
  const duration = Number(probe.stdout.trim())
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Media has no usable duration')
  return duration
}

/** Node HTTP has no fixed response-header timeout that truncates long lectures. */
async function inferAudio(url: URL, audio: string, language: TranscriptionLanguage, signal: AbortSignal, timeoutMs: number): Promise<Record<string, unknown>> {
  const boundary = `offlineacademy-${randomUUID()}`
  const fields: Record<string, string> = {
    response_format: 'verbose_json', language, translate: 'false', no_timestamps: 'false',
    token_timestamps: 'false', no_language_probabilities: 'true',
  }
  const prefix = Buffer.from(Object.entries(fields).map(([key, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`).join('')
    + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n`)
  const suffix = Buffer.from(`\r\n--${boundary}--\r\n`)
  const audioBytes = (await stat(audio)).size
  let request: ClientRequest | undefined
  let body: Readable | undefined
  try {
    const raw = await new Promise<string>((resolveResponse, reject) => {
      request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
        method: 'POST', signal,
        headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': prefix.length + audioBytes + suffix.length },
      }, response => {
        let size = 0
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > 16 * 1024 * 1024) response.destroy(new Error('Whisper response exceeds 16 MiB'))
          else chunks.push(chunk)
        })
        response.once('error', reject)
        response.once('aborted', () => reject(new Error('Whisper closed the response before completion')))
        response.once('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) reject(new Error(`Whisper returned HTTP ${response.statusCode}: ${text.slice(0, 300)}`))
          else resolveResponse(text)
        })
      })
      request.once('error', reject)
      request.setTimeout(timeoutMs, () => request?.destroy(new Error('Whisper request timed out')))
      body = Readable.from((async function* () {
        yield prefix
        for await (const chunk of createReadStream(audio, { signal })) yield chunk
        yield suffix
      })())
      pipeline(body, request, error => { if (error) reject(error) })
    })
    const result: unknown = JSON.parse(raw)
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Whisper returned an invalid JSON response')
    return result as Record<string, unknown>
  } finally {
    body?.destroy()
    request?.destroy()
  }
}

export async function transcribeMedia(filePath: string, options: TranscribeMediaOptions): Promise<TranscriptionResult> {
  if (!isTranscriptionLanguage(options.language)) throw new Error('Choose auto, en, fr, or it for transcription')
  const url = new URL(options.whisperUrl)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Whisper URL must be an HTTP(S) endpoint without embedded credentials')
  if (!url.pathname || url.pathname === '/') url.pathname = '/inference'
  if (!options.model.trim()) throw new Error('A Whisper model identifier is required')
  for (const value of [options.offsetSeconds, options.durationSeconds]) {
    if (value !== undefined && (!Number.isFinite(value) || value < 0)) throw new Error('Audio offset and duration must be nonnegative finite numbers')
  }
  if (options.durationSeconds === 0) throw new Error('Audio excerpt duration must be positive')
  const configuredTimeout = Number(process.env.WHISPER_TIMEOUT_MS || 7_200_000)
  const timeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : 7_200_000
  const controller = new AbortController()
  const abort = () => controller.abort(options.signal?.reason)
  if (options.signal?.aborted) abort()
  else options.signal?.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(() => controller.abort(new Error('Transcription timed out')), timeoutMs)
  let directory: string | undefined
  try {
    directory = await mkdtemp(join(tmpdir(), 'offlineacademy-transcription-'))
    const audio = join(directory, 'audio.wav')
    const args = ['-nostdin', '-hide_banner', '-loglevel', 'info']
    if (options.offsetSeconds !== undefined) args.push('-ss', String(options.offsetSeconds))
    args.push('-i', filePath)
    if (options.durationSeconds !== undefined) args.push('-t', String(options.durationSeconds))
    args.push('-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000', '-af', 'volumedetect', '-c:a', 'pcm_s16le', audio)
    const extraction = await run(process.env.FFMPEG_PATH || 'ffmpeg', args, controller.signal)
    const duration = await probeMediaDuration(audio, controller.signal)
    const maxVolume = extraction.stderr.match(/max_volume:\s*(-?inf|[-\d.]+)\s*dB/i)?.[1]
    const silent = maxVolume !== undefined && (maxVolume.toLowerCase() === '-inf' || Number(maxVolume) < -65)
    const base = { requestedLanguage: options.language, model: options.model, duration }
    if (silent) return { ...base, text: '', segments: [], language: options.language === 'auto' ? 'en' : options.language, outcome: 'no_speech' }

    const result = await inferAudio(url, audio, options.language, controller.signal, timeoutMs)
    const segments = normalizeTranscriptSegments(result.segments, duration)
    if (!segments.length && typeof result.text === 'string' && result.text.trim()) throw new Error('Whisper returned text without usable segment timestamps')
    let language: 'en' | 'fr' | 'it'
    try { language = options.language === 'auto' ? normalizeTranscriptLanguage(result.language) : options.language }
    catch (error) { throw new Error(`NEEDS_LANGUAGE: ${(error as Error).message}`) }
    return { ...base, language, text: segments.map(segment => segment.text).join('\n'), segments, outcome: segments.length ? 'ready' : 'no_speech' }
  } finally {
    clearTimeout(timeout)
    options.signal?.removeEventListener('abort', abort)
    if (directory) await rm(directory, { recursive: true, force: true })
  }
}
