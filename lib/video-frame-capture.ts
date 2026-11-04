function waitForMedia(video: HTMLVideoElement, event: 'loadedmetadata' | 'loadeddata' | 'seeked', signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      video.removeEventListener(event, ready)
      video.removeEventListener('error', failed)
      signal.removeEventListener('abort', aborted)
    }
    const ready = () => { cleanup(); resolve() }
    const failed = () => { cleanup(); reject(new Error('Your browser could not read this video. You can upload a cover instead.')) }
    const aborted = () => { cleanup(); reject(new DOMException('Frame capture cancelled', 'AbortError')) }
    const timer = setTimeout(() => { cleanup(); reject(new Error('This video is taking too long to load. Try again or upload a cover.')) }, 20000)
    video.addEventListener(event, ready, { once: true })
    video.addEventListener('error', failed, { once: true })
    signal.addEventListener('abort', aborted, { once: true })
    if (signal.aborted) aborted()
  })
}

export async function loadFrameVideo(video: HTMLVideoElement, src: string, signal: AbortSignal) {
  video.muted = true
  video.preload = 'metadata'
  video.playsInline = true
  const ready = waitForMedia(video, 'loadedmetadata', signal)
  video.src = src
  video.load()
  await ready
  if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error('This video has no readable duration. You can upload a cover instead.')
  return video.duration
}

export async function captureVideoFrame(video: HTMLVideoElement, time: number, signal: AbortSignal) {
  if (signal.aborted) throw new DOMException('Frame capture cancelled', 'AbortError')
  const timestamp = Math.max(0, Math.min(time, Math.max(0, video.duration - 0.05)))
  if (Math.abs(video.currentTime - timestamp) > 0.01) {
    const ready = waitForMedia(video, 'seeked', signal)
    video.currentTime = timestamp
    await ready
  } else if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    await waitForMedia(video, 'loadeddata', signal)
  }
  if (signal.aborted) throw new DOMException('Frame capture cancelled', 'AbortError')
  if (!video.videoWidth || !video.videoHeight) throw new Error('There is no video frame at this time. Try another moment.')
  const canvas = document.createElement('canvas')
  canvas.width = 1280
  canvas.height = 720
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Frame capture is unavailable in this browser. You can upload a cover instead.')
  const scale = Math.max(canvas.width / video.videoWidth, canvas.height / video.videoHeight)
  const width = video.videoWidth * scale, height = video.videoHeight * scale
  context.drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height)
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9))
  if (!blob) throw new Error('Could not capture this frame. Try another moment.')
  return new File([blob], `frame-${timestamp.toFixed(2)}s.jpg`, { type: 'image/jpeg' })
}
