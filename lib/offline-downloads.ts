import type { VideoPlayerType } from './video-player-settings'

export interface OfflineLesson {
  id: string
  title: string
  course: string
}

export interface OfflineTrack {
  src: string
  srcLang: string
  label: string
  default?: boolean
}

export interface SavedLesson extends OfflineLesson {
  bytes: number
  savedAt: number
  playerType: VideoPlayerType
}

interface SavedMedia {
  video: Blob
  subtitles: (Omit<OfflineTrack, 'src'> & { file: Blob })[]
}

const changeKey = 'offlineacademy:downloads-changed'

function openDownloads(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('offlineacademy-downloads', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('lessons', { keyPath: 'id' })
      request.result.createObjectStore('videos')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function transaction<T>(stores: string[], mode: IDBTransactionMode, action: (tx: IDBTransaction) => IDBRequest<T>, signal?: AbortSignal): Promise<T> {
  const db = await openDownloads()
  try {
    return await new Promise<T>((resolve, reject) => {
      signal?.throwIfAborted()
      const tx = db.transaction(stores, mode)
      const abort = () => tx.abort()
      signal?.addEventListener('abort', abort, { once: true })
      tx.onabort = () => {
        signal?.removeEventListener('abort', abort)
        reject(tx.error || signal?.reason || new Error('Device storage is unavailable.'))
      }
      tx.oncomplete = () => {
        signal?.removeEventListener('abort', abort)
        resolve(request.result)
      }
      let request: IDBRequest<T>
      try {
        request = action(tx)
      } catch (error) {
        tx.abort()
        reject(error)
      }
    })
  } finally {
    db.close()
  }
}

export function listDownloads(): Promise<SavedLesson[]> {
  return transaction(['lessons'], 'readonly', tx => tx.objectStore('lessons').getAll())
}

export function hasDownload(id: string) {
  return transaction(['lessons'], 'readonly', tx => tx.objectStore('lessons').count(id))
}

export function readVideo(id: string): Promise<SavedMedia | undefined> {
  return transaction(['videos'], 'readonly', tx => tx.objectStore('videos').get(id))
}

function notifyDownloadsChanged() {
  window.dispatchEvent(new Event(changeKey))
  try { localStorage.setItem(changeKey, crypto.randomUUID()) } catch {}
}

export function onDownloadsChanged(refresh: () => void) {
  const storage = (event: StorageEvent) => { if (event.key === changeKey || event.key === null) refresh() }
  window.addEventListener('pageshow', refresh)
  window.addEventListener(changeKey, refresh)
  window.addEventListener('storage', storage)
  return () => {
    window.removeEventListener('pageshow', refresh)
    window.removeEventListener(changeKey, refresh)
    window.removeEventListener('storage', storage)
  }
}

export async function deleteDownload(id: string) {
  await transaction(['videos', 'lessons'], 'readwrite', tx => {
    tx.objectStore('videos').delete(id)
    return tx.objectStore('lessons').delete(id)
  })
  notifyDownloadsChanged()
}

async function ensureOfflinePlayer(signal: AbortSignal) {
  const registration = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
  const worker = registration.installing || registration.waiting || registration.active
  if (!worker) throw new Error('The offline player is unavailable. Reload while connected and try again.')
  // Installation precaches the player and its exact build assets. An older
  // worker can still be active while the new one is downloading those files.
  await new Promise<void>((resolve, reject) => {
    const channel = new MessageChannel()
    const finish = (error?: Error) => {
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      worker.removeEventListener('statechange', check)
      channel.port1.close()
      channel.port2.close()
      if (error) reject(error)
      else resolve()
    }
    const abort = () => finish(new DOMException('Download cancelled', 'AbortError'))
    const unavailable = () => finish(new Error('Could not prepare the offline player. Reload while connected and try again.'))
    const check = () => {
      if (worker.state === 'redundant') unavailable()
      if (worker.state === 'activated') {
        worker.removeEventListener('statechange', check)
        channel.port1.onmessage = event => event.data === 'ready' ? finish() : unavailable()
        worker.postMessage('check-downloads-player', [channel.port2])
      }
    }
    const timeout = setTimeout(unavailable, 45000)
    signal.addEventListener('abort', abort, { once: true })
    worker.addEventListener('statechange', check)
    if (signal.aborted) abort()
    else check()
  })
}

// Let the browser spool the response to a Blob. The JS heap never holds a
// full lesson-sized array, and the player can seek directly in the saved Blob.
function downloadVideo(src: string, signal: AbortSignal, progress: (bytes: number, total: number) => void): Promise<Blob> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const xhr = new XMLHttpRequest()
    const abort = () => xhr.abort()
    xhr.open('GET', src)
    xhr.responseType = 'blob'
    xhr.onprogress = event => progress(event.loaded, event.lengthComputable ? event.total : 0)
    xhr.onload = () => {
      const file: Blob | null = xhr.response
      const length = Number(xhr.getResponseHeader('Content-Length'))
      if (xhr.status !== 200 || !file?.size || !file.type.startsWith('video/') ||
        (length > 0 && !xhr.getResponseHeader('Content-Encoding') && file.size !== length)) {
        reject(new Error('The complete video could not be downloaded. Reconnect and try again.'))
      } else resolve(file)
    }
    xhr.onerror = () => reject(new Error('Video download interrupted. Reconnect and try again.'))
    xhr.onabort = () => reject(new DOMException('Download cancelled', 'AbortError'))
    xhr.onloadend = () => signal.removeEventListener('abort', abort)
    signal.addEventListener('abort', abort, { once: true })
    xhr.send()
  })
}

export async function saveDownload(lesson: OfflineLesson, videoUrl: string, tracks: OfflineTrack[], playerType: VideoPlayerType,
  signal: AbortSignal, progress: (bytes: number, total: number) => void) {
  await ensureOfflinePlayer(signal)
  const subtitles: SavedMedia['subtitles'] = []
  for (const { src, ...track } of tracks) {
    const response = await fetch(src, { signal })
    if (!response.ok || !response.headers.get('Content-Type')?.startsWith('text/vtt')) {
      throw new Error(`Could not save ${track.label} subtitles. Reconnect and try again.`)
    }
    subtitles.push({ ...track, file: await response.blob() })
  }
  const video = await downloadVideo(videoUrl, signal, progress)
  signal.throwIfAborted()
  const metadata: SavedLesson = { ...lesson, playerType, savedAt: Date.now(),
    bytes: video.size + subtitles.reduce((sum, track) => sum + track.file.size, 0) }
  // Publish the library entry only when the full video and captions commit.
  await transaction(['videos', 'lessons'], 'readwrite', tx => {
    tx.objectStore('videos').put({ video, subtitles } satisfies SavedMedia, lesson.id)
    return tx.objectStore('lessons').put(metadata)
  }, signal)
  notifyDownloadsChanged()
}

export function downloadSize(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${Math.ceil(bytes / 1024)} KB`
}
