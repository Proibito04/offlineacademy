'use client'

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

const LOAD_TIMEOUT = 20000
const BUFFERING_DELAY = 300
const MAX_RETRIES = 2

export function useVideoPlayback(
  videoRef: RefObject<HTMLVideoElement>,
  src: string,
  initialTime: number,
  autoPlay: boolean,
) {
  const [isBuffering, setIsBuffering] = useState(true)
  const [isRetrying, setIsRetrying] = useState(false)
  const [playbackError, setPlaybackError] = useState<string | null>(null)
  const initialTimeRef = useRef(initialTime)
  initialTimeRef.current = initialTime
  const playRef = useRef<() => void>(() => {})
  const retryRef = useRef<() => void>(() => {})
  const sourceRestoreRef = useRef<{ time: number; playing: boolean; rate: number; volume: number; muted: boolean } | null>(null)
  const captureSourceRef = useRef<() => NonNullable<typeof sourceRestoreRef.current>>(() => ({ time: 0, playing: false, rate: 1, volume: 1, muted: false }))

  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    let disposed = false
    let initialized = false
    const restore = sourceRestoreRef.current
    sourceRestoreRef.current = null
    let reloading = Boolean(restore)
    let shouldPlay = restore ? restore.playing : autoPlay
    let resumeAt = Math.max(0, restore?.time ?? initialTimeRef.current ?? 0)
    if (restore) {
      video.playbackRate = restore.rate
      video.volume = restore.volume
      video.muted = restore.muted
    }
    let retries = 0
    let generation = 0
    let playPending = false
    let bufferingTimer: ReturnType<typeof setTimeout> | undefined
    let loadTimer: ReturnType<typeof setTimeout> | undefined
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    captureSourceRef.current = () => ({
      time: initialized && Number.isFinite(video.currentTime) ? video.currentTime : resumeAt,
      playing: initialized ? !video.paused && !video.ended : shouldPlay,
      rate: video.playbackRate, volume: video.volume, muted: video.muted,
    })

    const clearTimers = () => {
      clearTimeout(bufferingTimer)
      clearTimeout(loadTimer)
      clearTimeout(retryTimer)
      bufferingTimer = undefined
      loadTimer = undefined
      retryTimer = undefined
    }

    const ready = () => {
      clearTimers()
      setIsBuffering(false)
      setIsRetrying(false)
      setPlaybackError(null)
    }

    const fail = (message: string) => {
      clearTimers()
      setIsBuffering(false)
      setIsRetrying(false)
      setPlaybackError(message)
    }

    const requestPlay = () => {
      shouldPlay = true
      if (playPending) return
      playPending = true
      const playGeneration = generation
      void video.play().catch((error: unknown) => {
        if (disposed || generation !== playGeneration) return
        const name = error instanceof DOMException ? error.name : ''
        if (name === 'NotAllowedError') {
          // A blocked autoplay needs a user gesture, not another download.
          shouldPlay = false
          ready()
        } else if (name === 'NotSupportedError') {
          // Browsers also report this for a failed initial HTTP request.
          recover('This video is unavailable or its format is not supported by your browser.')
        }
        // Aborted play promises are expected when load() replaces a request.
        // Network failures are handled by the media error event and watchdog.
      }).finally(() => {
        if (generation === playGeneration) playPending = false
      })
    }

    const reload = () => {
      clearTimers()
      if (initialized && Number.isFinite(video.currentTime)) resumeAt = video.currentTime
      initialized = false
      reloading = true
      generation += 1
      playPending = false
      setPlaybackError(null)
      setIsBuffering(true)
      const playbackRate = video.playbackRate
      video.load()
      video.playbackRate = playbackRate
      watchLoading()
      if (shouldPlay) requestPlay()
    }

    const recover = (message: string) => {
      if (disposed || retryTimer) return
      clearTimeout(bufferingTimer)
      bufferingTimer = undefined
      clearTimeout(loadTimer)
      loadTimer = undefined
      if (retries >= MAX_RETRIES) {
        fail(message)
        return
      }
      retries += 1
      setIsBuffering(true)
      setIsRetrying(true)
      retryTimer = setTimeout(reload, retries * 1000)
    }

    const needsData = () => video.seeking || video.readyState < (
      video.paused ? HTMLMediaElement.HAVE_CURRENT_DATA : HTMLMediaElement.HAVE_FUTURE_DATA
    )

    const watchLoading = () => {
      // Even a buffered seek can briefly emit waiting with a low readyState.
      // Keep the current frame visible unless the wait actually persists.
      if (!bufferingTimer && !retryTimer) {
        bufferingTimer = setTimeout(() => {
          bufferingTimer = undefined
          if (needsData()) setIsBuffering(true)
          else ready()
        }, BUFFERING_DELAY)
      }
      if (!loadTimer && !retryTimer) {
        loadTimer = setTimeout(() => {
          // Background tabs can delay media events; check the actual state first.
          if (!needsData()) ready()
          else recover('The video is taking too long to load. Check your connection and try again.')
        }, LOAD_TIMEOUT)
      }
    }

    const metadata = () => {
      if (!initialized) {
        initialized = true
        // Apply the saved position once. Progress updates must not seek backward.
        if (resumeAt > 0 && Number.isFinite(video.duration)) {
          video.currentTime = Math.min(resumeAt, Math.max(0, video.duration - (restore ? 0 : 0.1)))
        }
      }
      reloading = false
      if (shouldPlay) requestPlay()
    }
    const playing = () => { shouldPlay = true; ready() }
    const playStarted = () => {
      shouldPlay = true
      if (video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) watchLoading()
    }
    const paused = () => {
      if (!reloading && !video.error) {
        shouldPlay = false
        if (initialized) ready()
      }
    }
    const seeking = () => {
      if (video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) watchLoading()
    }
    const seeked = () => {
      // Paused seeks may only decode the target frame, without firing playing.
      if (!needsData()) ready()
      else watchLoading()
    }
    const stalled = () => {
      // A browser may stop downloading because its buffer is full.
      if (video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) watchLoading()
    }
    const mediaError = () => {
      if (video.error?.code === MediaError.MEDIA_ERR_DECODE) {
        fail('Your browser could not decode this video. Try another browser or download the file.')
      } else if (video.error?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
        recover('This video is unavailable or its format is not supported by your browser.')
      } else {
        recover('The video could not be loaded. Check your connection and try again.')
      }
    }

    const listeners: Array<[string, () => void]> = [
      ['loadstart', watchLoading], ['loadedmetadata', metadata],
      ['loadeddata', ready], ['canplay', ready], ['play', playStarted], ['playing', playing],
      ['waiting', watchLoading], ['seeking', seeking], ['seeked', seeked], ['stalled', stalled],
      ['pause', paused], ['error', mediaError],
    ]
    for (const [event, listener] of listeners) video.addEventListener(event, listener)
    playRef.current = requestPlay
    retryRef.current = () => {
      retries = 0
      shouldPlay = true
      setIsRetrying(false)
      reload()
    }
    setPlaybackError(null)
    setIsRetrying(false)
    setIsBuffering(true)
    watchLoading()
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) metadata()
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) ready()
    if (shouldPlay) requestPlay()

    return () => {
      disposed = true
      clearTimers()
      for (const [event, listener] of listeners) video.removeEventListener(event, listener)
      playRef.current = () => {}
      retryRef.current = () => {}
    }
  }, [videoRef, src, autoPlay])

  return {
    isBuffering, isRetrying, playbackError,
    play: useCallback(() => playRef.current(), []),
    retry: useCallback(() => retryRef.current(), []),
    // Capture before React replaces src: the browser resets currentTime as soon
    // as the attribute changes. The next load restores this exact playback state.
    prepareSourceChange: useCallback(() => {
      sourceRestoreRef.current = captureSourceRef.current()
    }, []),
  }
}
