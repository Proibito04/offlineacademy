import { useEffect, type RefObject } from 'react'

const HOLD_DELAY_MS = 300

export function useVideoSeekAndHold(
  videoRef: RefObject<HTMLVideoElement>,
  src: string,
  enabled: boolean,
  play: () => void,
) {
  useEffect(() => {
    const video = videoRef.current
    const container = video?.closest('.video-player-container')
    if (!enabled || !video || !container) return

    let timer: number | undefined
    let previous: { rate: number; paused: boolean } | undefined

    const cancel = () => {
      window.clearTimeout(timer)
      timer = undefined
      if (previous) {
        video.playbackRate = previous.rate
        if (previous.paused) video.pause()
        previous = undefined
      }
    }

    const keyDown = (event: KeyboardEvent) => {
      const space = event.key === ' '
      if (!space && event.key !== 'ArrowRight') return
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      if (document.querySelector('[role="dialog"]')) return

      // Video.js controls live inside a shadow root. Respect the focused control,
      // including its sliders and menus, when deciding who owns this key.
      const path = event.composedPath()
      const target = path[0]
      if (target !== document.body && !path.includes(container)) return
      if (!(target instanceof HTMLElement) || target.isContentEditable) return
      if (target.closest('input, textarea, select, a[href], audio, [role^="menuitem"], [role="menu"], [role="combobox"], [role="textbox"]')) return
      if (target.closest('[role="slider"]') && !target.closest('media-time-slider')) return
      const button = target.closest('button, [role="button"]')
      if (button && space && !button.matches('media-play-button, [data-play-toggle]')) return

      if (!space && !Number.isFinite(video.duration)) return
      event.preventDefault()
      event.stopPropagation()
      if (!space) {
        video.currentTime = Math.min(video.duration, video.currentTime + 5)
        return
      }
      if (event.repeat || timer !== undefined || previous) return
      timer = window.setTimeout(() => {
        timer = undefined
        previous = { rate: video.playbackRate, paused: video.paused }
        video.playbackRate = Math.max(2, previous.rate)
        if (previous.paused) play()
      }, HOLD_DELAY_MS)
    }

    const keyUp = (event: KeyboardEvent) => {
      if (event.key !== ' ' || (timer === undefined && !previous)) return
      event.preventDefault()
      event.stopPropagation()
      const tapped = timer !== undefined
      cancel()
      if (tapped) {
        if (video.paused) play()
        else video.pause()
      }
    }
    const visibilityChange = () => { if (document.hidden) cancel() }

    // Capture before the Video.js skin handles its own Space and arrow shortcuts.
    window.addEventListener('keydown', keyDown, true)
    window.addEventListener('keyup', keyUp, true)
    window.addEventListener('blur', cancel)
    document.addEventListener('focusin', cancel)
    document.addEventListener('visibilitychange', visibilityChange)
    video.addEventListener('ended', cancel)
    return () => {
      cancel()
      window.removeEventListener('keydown', keyDown, true)
      window.removeEventListener('keyup', keyUp, true)
      window.removeEventListener('blur', cancel)
      document.removeEventListener('focusin', cancel)
      document.removeEventListener('visibilitychange', visibilityChange)
      video.removeEventListener('ended', cancel)
    }
  }, [enabled, play, src, videoRef])
}
