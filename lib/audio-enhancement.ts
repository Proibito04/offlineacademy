import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { MediaProcessError, runMediaProcess } from './media-process'

const VOICE_FILTERS = [
  'aresample=32000',
  'highpass=f=85',
  'lowpass=f=7500',
  'afftdn=nr=6:nf=-45:tn=1',
  'equalizer=f=2500:t=q:w=1:g=2',
  'dynaudnorm=f=500:g=31:p=0.85:m=3:r=0.12',
  'volume=4dB',
  'alimiter=limit=0.85:level=false:latency=true',
]
// afftdn uses a 25ms analysis window. Feed its tail, discard only the generated
// leading latency, then restore PTS; no original samples/silences are removed.
const DENOISE_DELAY_SECONDS = 0.025
const DENOISE_DELAY_SAMPLES = 800 // 25ms after the preset's 32kHz resampling.
// Change the version for any encoding/timeline change as well as filter changes.
export const AUDIO_PRESET_VERSION = 'voice-video-v3-' + createHash('sha256').update(`${VOICE_FILTERS.join(',')}|delay=${DENOISE_DELAY_SAMPLES}`).digest('hex').slice(0, 16)

export function audioEnhancementFilters(channels: number) {
  if (channels !== 1 && channels !== 2) throw new Error(`La traccia ha ${channels} canali: sono supportati solo audio mono o stereo.`)
  return [...(channels === 2 ? ['pan=mono|c0=0.5*c0+0.5*c1'] : []), ...VOICE_FILTERS].join(',')
}

interface ProbeStream {
  codec_type: string
  codec_name: string
  channels?: number
  sample_rate?: string
  start_time?: string
  duration?: string
  nb_frames?: string
}
interface MediaProbe { streams: ProbeStream[]; format: { start_time?: string; duration?: string } }
const number = (value: string | undefined) => value !== undefined && Number.isFinite(Number(value)) ? Number(value) : null

export async function probeEnhancedAudioMedia(path: string, signal?: AbortSignal): Promise<MediaProbe> {
  const controller = new AbortController()
  const abort = () => controller.abort(signal?.reason)
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) abort()
  const timeout = setTimeout(() => controller.abort(new Error('Il server non riesce a leggere il video entro il tempo previsto. Riprova.')), 30_000)
  try {
    const result = await runMediaProcess(process.env.FFPROBE_PATH || 'ffprobe', [
      '-v', 'error', '-show_entries', 'format=start_time,duration:stream=codec_type,codec_name,channels,sample_rate,start_time,duration,nb_frames', '-of', 'json', path,
    ], controller.signal)
    const parsed = JSON.parse(result.stdout) as MediaProbe
    if (!Array.isArray(parsed.streams) || !parsed.format) throw new Error('Impossibile leggere le informazioni del video.')
    return parsed
  } finally { clearTimeout(timeout); signal?.removeEventListener('abort', abort) }
}

export async function audioSourceFingerprint(path: string, relativePath: string) {
  const info = await stat(path)
  return createHash('sha256').update(JSON.stringify([relativePath, info.size, info.mtimeMs, info.ctimeMs])).digest('hex')
}

/** Back up original packets, then replace audio while copying video unchanged. */
export async function enhanceVideoAudio(input: string, directory: string, signal?: AbortSignal) {
  const source = await probeEnhancedAudioMedia(input, signal)
  const audio = source.streams.find(stream => stream.codec_type === 'audio')
  const video = source.streams.find(stream => stream.codec_type === 'video')
  if (!audio) throw new Error('Il video non contiene una traccia audio.')
  if (!video) throw new Error('Il file della lezione non contiene una traccia video.')
  const filters = audioEnhancementFilters(audio.channels || 0)
  const alignedFilters = `apad=pad_dur=${DENOISE_DELAY_SECONDS},${filters},atrim=start_sample=${DENOISE_DELAY_SAMPLES},asetpts=PTS-${DENOISE_DELAY_SECONDS}/TB`
  // Preserve every stream's relative PTS, including leading/trailing silence.
  // The only timestamp shift normalizes the whole container to browser time 0.
  const origin = number(source.format.start_time) ?? number(video.start_time) ?? 0
  const audioStart = number(audio.start_time) ?? origin
  const offset = audioStart - origin
  const sourceDuration = number(source.format.duration) ?? number(video.duration)
  const audioDuration = number(audio.duration) ?? (sourceDuration === null ? null : sourceDuration - offset)
  if (sourceDuration === null || sourceDuration <= 0 || audioDuration === null || audioDuration <= 0) {
    throw new Error('Il video non ha una durata audio valida.')
  }
  // AAC/ALAC can be copied losslessly into a browser-compatible M4A. Other
  // codecs use Matroska audio so the backup never requires a lossy re-encode.
  const originalExtension = ['aac', 'alac'].includes(audio.codec_name) ? 'm4a' : 'mka'
  const original = join(directory, `original.${originalExtension}`)
  const extension = extname(input).toLowerCase() === '.mkv' ? 'mkv' : 'mp4'
  const output = join(directory, `video.${extension}`)
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg'
  const common = ['-nostdin', '-n', '-hide_banner', '-loglevel', 'error', '-xerror', '-copyts', '-i', input]
  await runMediaProcess(ffmpeg, [
    ...common, '-map', '0:a:0', '-vn', '-map_metadata', '-1', '-map_chapters', '-1', '-c:a', 'copy',
    '-output_ts_offset', String(-audioStart), '-avoid_negative_ts', 'disabled', ...(originalExtension === 'm4a' ? ['-movflags', '+faststart'] : []), original,
  ], signal)
  await runMediaProcess(ffmpeg, [
    ...common, '-map', '0', '-map', '-0:a', '-map', '0:a:0',
    '-map_metadata', '0', '-map_chapters', '0', '-c', 'copy',
    '-af', alignedFilters, '-c:a', 'aac', '-b:a', '48k',
    // latency=true compensates the limiter; MP4 edit lists account for AAC
    // encoder priming. Do not use shortest, async resampling, or silence removal.
    '-output_ts_offset', String(-origin), '-avoid_negative_ts', 'disabled', ...(extension === 'mp4' ? ['-movflags', '+faststart'] : []), output,
  ], signal)
  const result = await probeEnhancedAudioMedia(output, signal)
  const encoded = result.streams.find(stream => stream.codec_type === 'audio')
  const copiedVideo = result.streams.find(stream => stream.codec_type === 'video')
  const duration = number(result.format.duration)
  const encodedDuration = number(encoded?.duration)
  const encodedStart = number(encoded?.start_time) ?? 0
  const resultOrigin = number(result.format.start_time) ?? 0
  // AAC rounds to sample/frame boundaries. More than two frames indicates a
  // truncated file or a timing change that cannot safely be attached to video.
  const tolerance = 2 * 1024 / 32000 + 0.01
  if (!encoded || !copiedVideo || copiedVideo.codec_name !== video.codec_name ||
      (video.nb_frames && copiedVideo.nb_frames && video.nb_frames !== copiedVideo.nb_frames) ||
      encoded.codec_name !== 'aac' || encoded.channels !== 1 || Number(encoded.sample_rate) !== 32000 ||
      duration === null || duration <= 0 || Math.abs(duration - sourceDuration) > tolerance ||
      (encodedDuration !== null && Math.abs(encodedDuration - audioDuration) > tolerance) ||
      Math.abs(encodedStart - resultOrigin - offset) > tolerance || (await stat(output)).size < 128) {
    throw new Error('Il video generato è incompleto o non mantiene durata e allineamento originali. Riprova.')
  }
  // Probe alone can accept truncated media with a valid header. Decode every
  // packet before publishing, without allocating the decoded recording in RAM.
  await runMediaProcess(ffmpeg, [
    '-nostdin', '-v', 'error', '-xerror', '-err_detect', 'explode', '-i', output,
    '-map', '0:a:0', '-f', 'null', '-',
  ], signal)
  const backup = await probeEnhancedAudioMedia(original, signal)
  const backupAudio = backup.streams.find(stream => stream.codec_type === 'audio')
  if (!backupAudio || backup.streams.length !== 1 || backupAudio.codec_name !== audio.codec_name || backupAudio.channels !== audio.channels ||
      (await stat(original)).size < 128) throw new Error('Il backup dell’audio originale è incompleto. Riprova.')
  return { duration, audioOffset: offset, sourceDuration, outputBytes: (await stat(output)).size,
    originalAudioBytes: (await stat(original)).size, originalAudioCodec: audio.codec_name,
    videoName: `video.${extension}`, originalName: `original.${originalExtension}` }
}

export function audioEnhancementError(error: unknown): string {
  if (error instanceof SyntaxError) return 'Il server non riesce a leggere le informazioni del video. Controlla il file e riprova.'
  if (error instanceof MediaProcessError) {
    return error.code === 'ENOENT'
      ? 'FFmpeg o ffprobe non è installato sul server. Installa le dipendenze e riprova.'
      : 'Non è stato possibile elaborare il video. Il file potrebbe essere danneggiato o il server non avere spazio disponibile. Riprova.'
  }
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'Il video sorgente non è disponibile. Controlla la cartella del corso e riprova.'
  if (code === 'EACCES' || code === 'EPERM') return 'Il server non può leggere il video o salvare la traccia audio. Controlla i permessi e riprova.'
  if (code === 'ENOSPC') return 'Spazio insufficiente sul server per salvare la traccia audio. Libera spazio e riprova.'
  return error instanceof Error ? error.message : 'Elaborazione audio non riuscita. Riprova.'
}
