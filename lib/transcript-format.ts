/** Shared transcript types and presentation helpers. Safe to import in the browser. */
export const TRANSCRIPTION_LANGUAGES = ['auto', 'en', 'fr', 'it'] as const
export type TranscriptionLanguage = typeof TRANSCRIPTION_LANGUAGES[number]
export type TranscriptLanguage = Exclude<TranscriptionLanguage, 'auto'>

export interface TranscriptSegment {
  start: number
  end: number
  text: string
}

export interface TranscriptionResult {
  text: string
  segments: TranscriptSegment[]
  language: TranscriptLanguage
  requestedLanguage: TranscriptionLanguage
  model: string
  duration: number
  outcome: 'ready' | 'no_speech'
}

export interface PortableTranscriptRecord extends TranscriptionResult {
  format: 'offlineacademy.transcript'
  version: 1
  task: 'transcribe'
  mediaSha256: string
  mediaBytes: number
  relativePathHint: string
  generatedAt: string
}

export function isTranscriptionLanguage(value: unknown): value is TranscriptionLanguage {
  return typeof value === 'string' && (TRANSCRIPTION_LANGUAGES as readonly string[]).includes(value)
}

export function normalizeTranscriptLanguage(value: unknown): TranscriptLanguage {
  const language = typeof value === 'string' ? value.trim().toLowerCase() : ''
  const names: Record<string, TranscriptLanguage> = { en: 'en', english: 'en', fr: 'fr', french: 'fr', it: 'it', italian: 'it' }
  if (!names[language]) throw new Error('Whisper could not identify English, French, or Italian. Select the course language and retry.')
  return names[language]
}

export function cleanTranscriptText(value: string): string {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim()
}

/** Whisper occasionally ends its final cue a few seconds beyond the supplied audio. */
export function normalizeTranscriptSegments(value: unknown, duration: number): TranscriptSegment[] {
  if (!Number.isFinite(duration) || duration < 0 || !Array.isArray(value)) throw new Error('Invalid transcript duration or segments')
  const segments: TranscriptSegment[] = []
  let previousStart = 0
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') throw new Error('Invalid transcript segment')
    const segment = raw as Record<string, unknown>
    const { start, end, text } = segment
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)
      || start < 0 || end < start || start < previousStart || typeof text !== 'string') throw new Error('Invalid transcript segment timing or text')
    if (end > duration + 3) throw new Error('Transcript timestamps exceed the audio duration')
    previousStart = start
    const trimmed = cleanTranscriptText(text)
    const clippedEnd = Math.min(end, duration)
    if (trimmed && start < clippedEnd) segments.push({ start, end: clippedEnd, text: trimmed })
  }
  return segments
}

export function transcriptTimestamp(seconds: number, milliseconds = false): string {
  const total = Math.max(0, Math.round(seconds * 1000))
  const hours = Math.floor(total / 3_600_000)
  const minutes = Math.floor((total % 3_600_000) / 60_000)
  const secs = Math.floor((total % 60_000) / 1000)
  const time = [hours, minutes, secs].map(part => String(part).padStart(2, '0')).join(':')
  return milliseconds ? `${time}.${String(total % 1000).padStart(3, '0')}` : time
}

export function formatTimestampedTranscript(segments: TranscriptSegment[]): string {
  return segments.map(segment => `[${transcriptTimestamp(segment.start)}] ${cleanTranscriptText(segment.text)}`).join('\n')
}

export function transcriptToVtt(segments: TranscriptSegment[]): string {
  const escapeCue = (text: string) => cleanTranscriptText(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return 'WEBVTT\n\n' + segments.map((segment, index) => `${index + 1}\n${transcriptTimestamp(segment.start, true)} --> ${transcriptTimestamp(segment.end, true)}\n${escapeCue(segment.text)}\n`).join('\n')
}

export function validatePortableTranscriptRecord(input: unknown): PortableTranscriptRecord {
  if (!input || typeof input !== 'object') throw new Error('Invalid transcript bundle record')
  const row = input as Record<string, unknown>
  if (row.format !== 'offlineacademy.transcript' || row.version !== 1 || row.task !== 'transcribe') throw new Error('Unsupported transcript bundle format/version/task')
  if (typeof row.mediaSha256 !== 'string' || !/^[a-f\d]{64}$/i.test(row.mediaSha256)
    || typeof row.mediaBytes !== 'number' || !Number.isSafeInteger(row.mediaBytes) || row.mediaBytes < 0) throw new Error('Invalid transcript media identity')
  if (typeof row.relativePathHint !== 'string' || !row.relativePathHint || row.relativePathHint.startsWith('/') || row.relativePathHint.startsWith('\\')
    || /^[a-z]:/i.test(row.relativePathHint) || row.relativePathHint.split(/[\\/]/).some(part => part === '..' || part === '.')) throw new Error('Invalid relative media path hint')
  if (!isTranscriptionLanguage(row.requestedLanguage) || typeof row.model !== 'string' || !row.model.trim()
    || typeof row.text !== 'string' || typeof row.duration !== 'number'
    || typeof row.generatedAt !== 'string' || !Number.isFinite(Date.parse(row.generatedAt))) throw new Error('Invalid transcript metadata')
  if (row.outcome !== 'ready' && row.outcome !== 'no_speech') throw new Error('Invalid transcript outcome')
  const language = normalizeTranscriptLanguage(row.language)
  const segments = normalizeTranscriptSegments(row.segments, row.duration)
  if (row.outcome === 'ready' && !segments.length) throw new Error('A completed transcript must contain timestamped speech')
  if (row.outcome === 'no_speech' && (segments.length || row.text.trim())) throw new Error('No-speech transcripts must be empty')
  return {
    format: 'offlineacademy.transcript', version: 1, task: 'transcribe',
    mediaSha256: row.mediaSha256.toLowerCase(), mediaBytes: row.mediaBytes,
    relativePathHint: row.relativePathHint.replace(/\\/g, '/'),
    text: segments.map(segment => segment.text).join('\n'), segments, language,
    requestedLanguage: row.requestedLanguage, model: row.model.trim(), duration: row.duration,
    outcome: row.outcome, generatedAt: new Date(row.generatedAt).toISOString(),
  }
}
