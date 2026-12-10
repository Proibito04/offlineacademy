const UPLOAD_IDLE_TIMEOUT = 120_000

function uploadRequest<T>(method: string, url: string, body: Blob | string | null, signal: AbortSignal,
  onProgress?: (loaded: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    let settled = false
    let timer: ReturnType<typeof setTimeout>
    const finish = (error?: Error, data?: T) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(data!)
    }
    const abort = () => { finish(new Error('Upload cancelled.')); xhr.abort() }
    const activity = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        finish(new Error('The upload stopped responding. Check your connection and the lesson list before trying again.'))
        xhr.abort()
      }, UPLOAD_IDLE_TIMEOUT)
    }
    xhr.open(method, url)
    if (body !== null) xhr.setRequestHeader('Content-Type', typeof body === 'string' ? 'application/json' : 'application/octet-stream')
    xhr.upload.onprogress = event => { activity(); onProgress?.(event.loaded) }
    xhr.upload.onload = activity
    xhr.onload = () => {
      if (xhr.status === 413) { finish(new Error('The remote server rejected this upload as too large. Reload this page and try again.')); return }
      let data: T & { error?: string }
      try { data = JSON.parse(xhr.responseText) }
      catch { finish(new Error('The server could not finish the upload. Check the lesson list before trying again.')); return }
      if (xhr.status < 200 || xhr.status >= 300) finish(new Error(data.error || 'Could not upload the lesson. Please try again.'))
      else finish(undefined, data)
    }
    xhr.onerror = () => finish(new Error('The connection was interrupted. Check the lesson list before trying again.'))
    xhr.onabort = () => finish(new Error('Upload cancelled.'))
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) { abort(); return }
    activity()
    try { xhr.send(body) }
    catch (error) { finish(error instanceof Error ? error : new Error('Could not start the upload.')) }
  })
}

async function discardSession(url: string) {
  // The aborted chunk may still be releasing its server-side lock.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await fetch(url, { method: 'DELETE', signal: controller.signal })
      if (response.status !== 409) break
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  } catch { /* Disconnected browsers leave sessions that expire on the server. */ }
  finally { clearTimeout(timer) }
}

/** Sequential small requests work through remote tunnels without buffering videos in memory. */
export async function uploadLessonVideo<T>(url: string, file: File, onProgress: (progress: number) => void, signal: AbortSignal) {
  if (!file.size) throw new Error('Choose a video to upload.')
  if (file.size > 20 * 1024 * 1024 * 1024) throw new Error('Choose a video smaller than 20 GB.')
  const target = new URL(url, window.location.href)
  const sessionsUrl = `${target.origin}${target.pathname}/uploads`
  let sessionUrl: string | undefined
  try {
    const session = await uploadRequest<{ uploadId: string; chunkSize: number }>('POST', sessionsUrl,
      JSON.stringify({ fileName: file.name, size: file.size }), signal)
    sessionUrl = `${sessionsUrl}/${encodeURIComponent(session.uploadId)}`
    if (!Number.isSafeInteger(session.chunkSize) || session.chunkSize <= 0 || session.chunkSize > 8 * 1024 * 1024) {
      throw new Error('The server could not start this upload. Reload the page and try again.')
    }
    for (let offset = 0; offset < file.size; offset += session.chunkSize) {
      const end = Math.min(offset + session.chunkSize, file.size)
      const result = await uploadRequest<{ received: number }>('PUT', `${sessionUrl}?offset=${offset}`, file.slice(offset, end), signal,
        loaded => onProgress(Math.min(99, Math.round((offset + loaded) / file.size * 100))))
      if (result.received !== end) throw new Error('The video upload was interrupted. Please try again.')
      onProgress(Math.min(99, Math.round(end / file.size * 100)))
    }
    onProgress(100)
    target.searchParams.set('uploadId', session.uploadId)
    return await uploadRequest<{ lesson: T }>('POST', target.href, null, signal)
  } catch (error) {
    if (sessionUrl) await discardSession(sessionUrl)
    throw error
  }
}
