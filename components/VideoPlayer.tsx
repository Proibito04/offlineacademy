'use client'

import * as React from 'react'
import { useState, useEffect, useRef, useCallback } from 'react'
import '@videojs/html/video/player'
import '@videojs/html/video/skin'
import { Play, Pause, Volume2, VolumeX, Maximize, Minimize, SkipBack, SkipForward, Loader2, HelpCircle, PictureInPicture2, Check } from 'lucide-react'
import { cn, formatTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { KeyboardShortcutsOverlay } from '@/components/KeyboardShortcutsOverlay'
import type { VideoPlayerType } from '@/lib/video-player-settings'
import { useVideoPlayback } from '@/lib/hooks/useVideoPlayback'
import { useVideoSeekAndHold } from '@/lib/hooks/useVideoSeekAndHold'
import { reconcileSubtitleSelection } from '@/lib/subtitle-selection'
import { LessonAudioEnhancement, useLessonAudioEnhancement } from '@/components/LessonAudioEnhancement'
import { SaveOfflineVideo } from '@/components/SaveOfflineVideo'
import type { OfflineLesson } from '@/lib/offline-downloads'

interface VideoSubtitleTrack {
  src: string
  srcLang: string
  label: string
  default?: boolean
}

interface VideoPlayerProps {
  lessonId?: string
  offlineLesson?: OfflineLesson
  playerType?: VideoPlayerType
  src: string
  poster?: string
  subtitles?: VideoSubtitleTrack[]
  onTimeUpdate?: (time: number) => void
  onComplete?: (time: number) => void
  onEnded?: (time: number) => void
  onProgressSave?: (time: number) => void
  renderEndScreen?: (onReplay: () => void) => React.ReactNode
  initialTime?: number
  autoPlay?: boolean
  seekRequest?: { time: number; nonce: number } | null
}

const SEEK_SAVE_DELAY_MS = 500
const PLAYBACK_SAVE_INTERVAL_MS = 5_000

function VideoJsFrame({ children }: { children: React.ReactNode }) {
  return React.createElement('video-player', null,
    React.createElement('video-skin', { class: 'block w-full aspect-video' }, children))
}

export function VideoPlayer(props: VideoPlayerProps) {
  return <LessonVideoPlayer key={props.playerType} {...props} />
}

function LessonVideoPlayer({
  lessonId,
  offlineLesson,
  playerType = 'custom',
  src,
  poster,
  subtitles,
  onTimeUpdate,
  onComplete,
  onEnded,
  onProgressSave,
  renderEndScreen,
  initialTime = 0,
  autoPlay = true,
  seekRequest = null,
}: VideoPlayerProps) {
  const useNativeControls = playerType === 'native'
  const useCustomControls = playerType === 'custom'
  const MediaFrame = playerType === 'videojs' ? VideoJsFrame : React.Fragment
  const containerRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [hasEnded, setHasEnded] = useState(false)
  const endScreenVisible = hasEnded && Boolean(renderEndScreen)
  const [currentTime, setCurrentTime] = useState(initialTime)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState(1)
  const [isMuted, setIsMuted] = useState(false)
  const enhancedAudio = useLessonAudioEnhancement(lessonId)
  // A completed job never switches tracks automatically, including on reopening.
  const [selectedAudioUrl, setSelectedAudioUrl] = useState<string | null>(null)
  const enhancedVideo = enhancedAudio.view?.video ?? null
  const usingEnhancedAudio = selectedAudioUrl !== null
  const playbackSrc = selectedAudioUrl || src
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [showControls, setShowControls] = useState(true)
  const [buffered, setBuffered] = useState(0)
  const [playbackRate, setPlaybackRate] = useState(1)
  const playbackRates = [0.75, 1, 1.25, 1.5, 2]
  const [showShortcuts, setShowShortcuts] = useState(false)
  const [isPiPSupported, setIsPiPSupported] = useState(false)
  const [isPiPActive, setIsPiPActive] = useState(false)
  const [hoverProgress, setHoverProgress] = useState<{ time: number; x: number } | null>(null)
  const [showSettingsMenu, setShowSettingsMenu] = useState(false)
  const [selectedSubtitle, setSelectedSubtitle] = useState<number | 'off'>(() => {
    const defaultIndex = subtitles?.findIndex(track => track.default) ?? -1
    return defaultIndex >= 0 ? defaultIndex : 'off'
  })
  const previousSubtitlesRef = useRef(subtitles)
  const subtitleMediaRef = useRef(src)
  const restoringSubtitlesRef = useRef(false)
  if (previousSubtitlesRef.current !== subtitles || subtitleMediaRef.current !== src) restoringSubtitlesRef.current = true
  const settingsMenuRef = useRef<HTMLDivElement>(null)
  const controlsTimeoutRef = useRef<ReturnType<typeof setTimeout>>()
  const progressSaveTimeoutRef = useRef<ReturnType<typeof setTimeout>>()
  const pendingSaveRef = useRef<number | null>(null)
  const onProgressSaveRef = useRef(onProgressSave)
  const lastSeekNonceRef = useRef<number | null>(null)
  const completionNotifiedRef = useRef(false)
  const { isBuffering, isRetrying, playbackError, play, retry, prepareSourceChange } = useVideoPlayback(videoRef, playbackSrc, initialTime, autoPlay)
  useVideoSeekAndHold(videoRef, playbackSrc, !useNativeControls && !endScreenVisible && !playbackError, play)

  const formatTimeDisplay = (seconds: number) => formatTime(seconds)

  useEffect(() => {
    completionNotifiedRef.current = false
    setHasEnded(false)
    setSelectedAudioUrl(null)
  }, [src])

  const toggleMute = useCallback(() => {
    const next = !isMuted
    setIsMuted(next)
    if (videoRef.current) videoRef.current.muted = next
  }, [isMuted])

  useEffect(() => {
    if (selectedAudioUrl && enhancedAudio.view && selectedAudioUrl !== enhancedAudio.view.video?.url) {
      prepareSourceChange()
      setSelectedAudioUrl(null)
    }
  }, [selectedAudioUrl, enhancedAudio.view, prepareSourceChange])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    const handleEnterPiP = () => setIsPiPActive(true)
    const handleLeavePiP = () => setIsPiPActive(false)

    video.addEventListener('enterpictureinpicture', handleEnterPiP)
    video.addEventListener('leavepictureinpicture', handleLeavePiP)

    return () => {
      video.removeEventListener('enterpictureinpicture', handleEnterPiP)
      video.removeEventListener('leavepictureinpicture', handleLeavePiP)
    }
  }, [])

  useEffect(() => {
    if (typeof document !== 'undefined') {
      setIsPiPSupported(Boolean((document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled))
    }
  }, [])

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement))
    }

    document.addEventListener('fullscreenchange', handleFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange)
  }, [])

  const handleMouseMove = useCallback(() => {
    setShowControls(true)
    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current)
    controlsTimeoutRef.current = setTimeout(() => setShowControls(false), 3000)
  }, [])

  const toggleFullscreen = useCallback(async () => {
    if (document.fullscreenElement) {
      await document.exitFullscreen()
      return
    }
    const container = containerRef.current
    if (!container) return
    try {
      await container.requestFullscreen({ navigationUI: 'hide' })
    } catch {
      await container.requestFullscreen()
    }
  }, [])

  const togglePlay = useCallback(() => {
    if (!videoRef.current) return
    if (isPlaying) {
      videoRef.current.pause()
    } else {
      play()
    }
  }, [isPlaying, play])

  const togglePictureInPicture = useCallback(async () => {
    if (!videoRef.current) return

    const video = videoRef.current
    const doc = document as Document & { pictureInPictureEnabled?: boolean; pictureInPictureElement?: Element | null }

    if (!doc.pictureInPictureEnabled) {
      window.alert('Picture-in-Picture is not supported in this browser.')
      return
    }

    try {
      if (doc.pictureInPictureElement === video) {
        await doc.exitPictureInPicture?.()
      } else {
        await video.requestPictureInPicture?.()
      }
    } catch (error) {
      console.error('Picture-in-Picture toggle failed:', error)
    }
  }, [])

  // Send the latest unsaved position now (pause, page hide, lesson switch, unmount).
  const flushProgress = useCallback(() => {
    if (progressSaveTimeoutRef.current) clearTimeout(progressSaveTimeoutRef.current)
    progressSaveTimeoutRef.current = undefined
    const time = pendingSaveRef.current
    pendingSaveRef.current = null
    if (time != null && Number.isFinite(time)) onProgressSaveRef.current?.(time)
  }, [])

  // Seeks debounce briefly; playback is throttled so a save still happens while
  // timeupdate keeps firing (a reset-on-every-call debounce would never fire).
  const saveProgress = useCallback((time: number, delay = SEEK_SAVE_DELAY_MS) => {
    pendingSaveRef.current = time
    if (progressSaveTimeoutRef.current) {
      if (delay >= PLAYBACK_SAVE_INTERVAL_MS) return
      clearTimeout(progressSaveTimeoutRef.current)
    }
    progressSaveTimeoutRef.current = setTimeout(flushProgress, delay)
  }, [flushProgress])

  // Flush with the callback of the lesson that was playing: cleanups run before
  // this effect hands the ref the next lesson's callback.
  useEffect(() => {
    onProgressSaveRef.current = onProgressSave
  })

  useEffect(() => {
    const flushWhenHidden = () => {
      if (document.visibilityState === 'hidden') flushProgress()
    }
    window.addEventListener('pagehide', flushProgress)
    document.addEventListener('visibilitychange', flushWhenHidden)
    return () => {
      window.removeEventListener('pagehide', flushProgress)
      document.removeEventListener('visibilitychange', flushWhenHidden)
      flushProgress()
    }
  }, [src, flushProgress])

  const seekToPercent = (percent: number) => {
    if (videoRef.current && duration > 0) {
      videoRef.current.currentTime = (percent / 100) * duration
      setCurrentTime(videoRef.current.currentTime)
      saveProgress(videoRef.current.currentTime)
    }
  }

  const handleProgressHover = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (duration > 0) {
      const rect = e.currentTarget.getBoundingClientRect()
      const percent = (e.clientX - rect.left) / rect.width
      const hoverTime = percent * duration
      setHoverProgress({ time: hoverTime, x: e.clientX - rect.left })
    }
  }, [duration])

  const handleProgressLeave = useCallback(() => {
    setHoverProgress(null)
  }, [])

  const handleProgressClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (videoRef.current && duration > 0) {
      const rect = e.currentTarget.getBoundingClientRect()
      const percent = (e.clientX - rect.left) / rect.width
      videoRef.current.currentTime = percent * duration
      setCurrentTime(videoRef.current.currentTime)
      saveProgress(videoRef.current.currentTime)
    }
  }, [duration, saveProgress])

  useEffect(() => {
    if (!useCustomControls || endScreenVisible) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!videoRef.current) return
      const video = videoRef.current

      if (e.defaultPrevented || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      if (document.querySelector('[role="dialog"]') && e.key !== '?') return

      switch (e.key) {
        case '?':
          if (e.shiftKey) {
            e.preventDefault()
            setShowShortcuts(prev => !prev)
          }
          break
        case 'k':
          e.preventDefault()
          togglePlay()
          break
        case 'j':
        case 'ArrowLeft':
          e.preventDefault()
          video.currentTime = Math.max(0, video.currentTime - 10)
          saveProgress(video.currentTime)
          break
        case 'l':
          e.preventDefault()
          video.currentTime = Math.min(video.duration, video.currentTime + 30)
          saveProgress(video.currentTime)
          break
        case 'ArrowUp':
          e.preventDefault()
          video.volume = Math.min(1, video.volume + 0.1)
          setVolume(video.volume)
          setIsMuted(false)
          break
        case 'ArrowDown':
          e.preventDefault()
          video.volume = Math.max(0, video.volume - 0.1)
          setVolume(video.volume)
          if (video.volume === 0) setIsMuted(true)
          break
        case 'm':
          toggleMute()
          break
        case 'f':
          e.preventDefault()
          void toggleFullscreen()
          break
        case 'p':
        case 'i':
          e.preventDefault()
          togglePictureInPicture()
          break
        case 'Escape':
          e.preventDefault()
          if (showShortcuts) {
            setShowShortcuts(false)
            break
          }
          if (document.fullscreenElement) {
            document.exitFullscreen()
            break
          }
          if (isPiPActive) {
            togglePictureInPicture()
          }
          break
        case ',':
        case '[':
          video.playbackRate = Math.max(0.25, video.playbackRate - 0.25)
          setPlaybackRate(video.playbackRate)
          break
        case '.':
        case ']':
          video.playbackRate = Math.min(2, video.playbackRate + 0.25)
          setPlaybackRate(video.playbackRate)
          break
        case '0':
        case '1':
        case '2':
        case '3':
        case '4':
        case '5':
        case '6':
        case '7':
        case '8':
        case '9':
          e.preventDefault()
          seekToPercent(parseInt(e.key) * 10)
          break
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [useCustomControls, endScreenVisible, togglePlay, toggleMute, toggleFullscreen, saveProgress, duration, seekToPercent, togglePictureInPicture, showShortcuts, isPiPActive])

  const handleLoadedMetadata = () => {
    if (videoRef.current) {
      setDuration(Number.isFinite(videoRef.current.duration) ? videoRef.current.duration : 0)
      // A source switch reloads the same subtitle elements. Keep the user's
      // current caption selection in both native and custom players.
      const tracks = videoRef.current.textTracks
      for (let index = 0; index < tracks.length; index++) tracks[index].mode = selectedSubtitle === index ? 'showing' : 'disabled'
    }
  }

  const handleTimeUpdate = () => {
    if (videoRef.current && videoRef.current.readyState >= 1 && !videoRef.current.error) {
      const time = videoRef.current.currentTime
      setCurrentTime(time)
      onTimeUpdate?.(time)
      const videoDuration = videoRef.current.duration
      if (!completionNotifiedRef.current && Number.isFinite(videoDuration) && videoDuration > 0 && time >= videoDuration * 0.98) {
        completionNotifiedRef.current = true
        onComplete?.(time)
      }
      saveProgress(time, PLAYBACK_SAVE_INTERVAL_MS)
    }
  }

  const handleDurationChange = () => {
    if (videoRef.current) {
      setDuration(Number.isFinite(videoRef.current.duration) ? videoRef.current.duration : 0)
    }
  }

  const handleProgress = () => {
    if (videoRef.current && videoRef.current.buffered.length > 0) {
      setBuffered(videoRef.current.buffered.end(videoRef.current.buffered.length - 1))
    }
  }

  const handleEnded = () => {
    setIsPlaying(false)
    setHasEnded(true)
    setShowShortcuts(false)
    setShowSettingsMenu(false)
    if (progressSaveTimeoutRef.current) clearTimeout(progressSaveTimeoutRef.current)
    progressSaveTimeoutRef.current = undefined
    pendingSaveRef.current = null
    const time = videoRef.current?.currentTime
    if (time != null && Number.isFinite(time)) {
      setCurrentTime(time)
      onTimeUpdate?.(time)
      if (!completionNotifiedRef.current) {
        completionNotifiedRef.current = true
        onComplete?.(time)
      }
      onProgressSave?.(time)
    }
    // The native and Video.js fullscreen surfaces exclude our end screen.
    const fullscreen = document.fullscreenElement
    if (renderEndScreen && fullscreen && fullscreen !== containerRef.current && containerRef.current?.contains(fullscreen)) {
      void document.exitFullscreen().catch(() => {})
    }
    onEnded?.(time ?? 0)
  }

  const handleReplay = () => {
    const video = videoRef.current
    if (!video) return
    video.currentTime = 0
    setCurrentTime(0)
    onTimeUpdate?.(0)
    setHasEnded(false)
    saveProgress(0)
    play()
  }

  const handlePlay = () => {
    setIsPlaying(true)
    setHasEnded(false)
  }

  const handlePause = () => {
    setIsPlaying(false)
    if (videoRef.current && videoRef.current.readyState >= 1 && !videoRef.current.error) {
      saveProgress(videoRef.current.currentTime)
    }
  }

  const handleVolumeChangeNative = () => {
    if (videoRef.current) {
      setVolume(videoRef.current.volume)
      setIsMuted(videoRef.current.muted)
    }
  }

  const handleRateChange = () => {
    if (videoRef.current) {
      setPlaybackRate(videoRef.current.playbackRate)
    }
  }

  useEffect(() => {
    // A cached video can load before React attaches its media event handlers.
    const video = videoRef.current
    if (!video || video.readyState < 1) return
    setDuration(Number.isFinite(video.duration) ? video.duration : 0)
    setCurrentTime(video.currentTime)
    if (video.buffered.length > 0) setBuffered(video.buffered.end(video.buffered.length - 1))
  }, [playbackSrc])

  useEffect(() => {
    if (!videoRef.current || !seekRequest || lastSeekNonceRef.current === seekRequest.nonce) return
    lastSeekNonceRef.current = seekRequest.nonce

    const nextTime = Math.max(0, seekRequest.time)
    setHasEnded(false)
    videoRef.current.currentTime = nextTime
    setCurrentTime(nextTime)
    saveProgress(nextTime)

    play()
  }, [seekRequest?.nonce, saveProgress, play])

  useEffect(() => {
    return () => {
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current)
    }
  }, [])

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (settingsMenuRef.current && !settingsMenuRef.current.contains(e.target as Node)) {
        setShowSettingsMenu(false)
      }
    }
    if (showSettingsMenu) {
      document.addEventListener('mousedown', handleClickOutside)
    }
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [showSettingsMenu])

  useEffect(() => {
    const previous = previousSubtitlesRef.current
    const mediaChanged = subtitleMediaRef.current !== src
    const selected = reconcileSubtitleSelection(selectedSubtitle, previous, subtitles, mediaChanged)
    previousSubtitlesRef.current = subtitles
    subtitleMediaRef.current = src
    setSelectedSubtitle(selected)
    // Native menus manage selection themselves between updates. Restore it when a
    // generated <track> is replaced with a new content version.
    if (!useCustomControls) {
      const tracks = videoRef.current?.textTracks
      if (tracks) for (let index = 0; index < tracks.length; index++) {
        tracks[index].mode = selected === index ? 'showing' : 'disabled'
      }
    }
    restoringSubtitlesRef.current = false
  }, [src, subtitles, selectedSubtitle, useCustomControls])

  useEffect(() => {
    if (useCustomControls) return
    const tracks = videoRef.current?.textTracks
    if (!tracks) return
    const updateSelection = () => {
      if (restoringSubtitlesRef.current) return
      let selected: number | 'off' = 'off'
      for (let index = 0; index < tracks.length; index++) {
        if (tracks[index].mode === 'showing') { selected = index; break }
      }
      setSelectedSubtitle(selected)
    }
    tracks.addEventListener('change', updateSelection)
    return () => tracks.removeEventListener('change', updateSelection)
  }, [useCustomControls])

  useEffect(() => {
    if (!useCustomControls) return

    const textTracks = videoRef.current?.textTracks
    if (!textTracks) return

    for (let index = 0; index < textTracks.length; index += 1) {
      textTracks[index].mode = selectedSubtitle === index ? 'showing' : 'disabled'
    }
  }, [useCustomControls, selectedSubtitle, subtitles])

  const hasSubtitles = Boolean(subtitles && subtitles.length > 0)
  const captionsEnabled = selectedSubtitle !== 'off'
  const toggleCaptions = () => {
    if (!hasSubtitles) return
    if (captionsEnabled) {
      setSelectedSubtitle('off')
      return
    }
    const defaultIndex = subtitles?.findIndex(track => track.default) ?? -1
    setSelectedSubtitle(defaultIndex >= 0 ? defaultIndex : 0)
  }

  return (
    <>
    <div
      ref={containerRef}
      className="video-player-container"
      onMouseMove={useCustomControls ? handleMouseMove : undefined}
      onMouseLeave={useCustomControls ? () => setShowControls(false) : undefined}
    >
      <div className="relative w-full h-full" style={{ position: 'relative' }}>
        <MediaFrame>
          <video
            ref={videoRef}
            src={playbackSrc}
            poster={poster}
            preload={autoPlay ? 'auto' : 'metadata'}
            playsInline
            controls={useNativeControls && !endScreenVisible}
            onLoadedMetadata={handleLoadedMetadata}
            onTimeUpdate={handleTimeUpdate}
            onDurationChange={handleDurationChange}
            onProgress={handleProgress}
            onEnded={handleEnded}
            onPlay={handlePlay}
            onPause={handlePause}
            onVolumeChange={handleVolumeChangeNative}
            onRateChange={handleRateChange}
            onClick={useCustomControls ? togglePlay : undefined}
            className={cn('w-full h-full', useCustomControls && 'cursor-pointer')}
          >
            {subtitles?.map((track, index) => (
              <track
                key={`${track.srcLang}-${track.src}`}
                kind="subtitles"
                src={track.src}
                srcLang={track.srcLang}
                label={track.label}
                default={useCustomControls ? selectedSubtitle === index : track.default}
              />
            ))}
          </video>
        </MediaFrame>
      </div>

      {endScreenVisible && (
        <div className="absolute inset-0 z-30 overflow-y-auto bg-background">
          {renderEndScreen?.(handleReplay)}
        </div>
      )}

      {!endScreenVisible && playbackError && (
        <div role="alert" className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-black/80 p-6 text-center text-white">
          <p className="max-w-md text-sm">{playbackError}</p>
          <div className="flex items-center gap-3">
            <Button type="button" onClick={retry}>Retry video</Button>
            {!playbackSrc.startsWith('blob:') && <a href={playbackSrc + (playbackSrc.includes('?') ? '&' : '?') + 'download=1'} className="text-sm underline underline-offset-4">Download video</a>}
          </div>
        </div>
      )}

      {!endScreenVisible && isBuffering && (playerType !== 'videojs' || isRetrying) && !playbackError && (
        <div role="status" className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black/40 text-white pointer-events-none">
          <Loader2 className="h-8 w-8 animate-spin" />
          <span className="text-sm">{isRetrying ? 'Reconnecting to video…' : 'Loading video…'}</span>
        </div>
      )}

      {!endScreenVisible && useCustomControls && !isPlaying && !isBuffering && !playbackError && (
        <button type="button" data-play-toggle onClick={play} aria-label="Play video" className="absolute left-1/2 top-1/2 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white">
          <Play className="h-8 w-8" />
        </button>
      )}

      {!endScreenVisible && useCustomControls && <div
        className={cn(
          'absolute bottom-0 left-0 right-0 p-3 bg-gradient-to-t from-black/90 to-transparent transition-opacity duration-200',
          showControls || isPlaying ? 'opacity-100' : 'opacity-0 pointer-events-none'
        )}
      >
        <div className="flex items-center gap-3 mb-2 relative">
          <span className="text-xs text-white font-mono w-12 text-right">
            {formatTimeDisplay(currentTime)}
          </span>
          <div
            className="flex-1 h-1.5 bg-white/20 rounded-full cursor-pointer relative"
            onMouseMove={handleProgressHover}
            onMouseLeave={handleProgressLeave}
            onClick={handleProgressClick}
          >
            {buffered > 0 && duration > 0 && (
              <div
                className="absolute top-0 left-0 h-full bg-white/30 rounded-full"
                style={{ width: `${(buffered / duration) * 100}%` }}
              />
            )}
            <div
              className="absolute top-0 left-0 h-full bg-primary rounded-full transition-none"
              style={{ width: `${duration > 0 ? (currentTime / duration) * 100 : 0}%` }}
            />
            {hoverProgress && (
              <div
                className="absolute bottom-full left-0 mb-2 transform -translate-x-1/2 transition-opacity duration-100 opacity-100 pointer-events-none z-20"
                style={{ left: `${(hoverProgress.x / (duration > 0 ? 1 : 1)) * 100}%` }}
              >
                <div className="bg-black/90 text-white text-xs px-2 py-1 rounded whitespace-nowrap shadow-lg">
                  {formatTimeDisplay(hoverProgress.time)}
                </div>
                <div className="w-0 h-0 border-4 border-t-black/90 border-r-transparent border-l-transparent border-b-transparent mt-1" />
              </div>
            )}
          </div>
          <span className="text-xs text-white font-mono w-12">
            {formatTimeDisplay(duration)}
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex items-center gap-0 sm:gap-2">
            <Button
              variant="ghost"
              size="icon"
              className="h-9 w-9 sm:h-10 sm:w-10 text-white hover:bg-white/20 hover:text-white"
              onClick={togglePlay}
              data-play-toggle
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-9 w-9 sm:h-10 sm:w-10 text-white hover:bg-white/20 hover:text-white"
              onClick={() => videoRef.current && (videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime - 10))}
              aria-label="Rewind 10s"
            >
              <SkipBack className="h-5 w-5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-9 w-9 sm:h-10 sm:w-10 text-white hover:bg-white/20 hover:text-white"
              onClick={() => videoRef.current && (videoRef.current.currentTime = Math.min(duration, videoRef.current.currentTime + 30))}
              aria-label="Forward 30s"
            >
              <SkipForward className="h-5 w-5" />
            </Button>
          </div>

          <div className="flex items-center gap-0 sm:gap-2 relative">
            <div className="flex items-center gap-0 sm:gap-2">
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9 sm:h-10 sm:w-10 text-white hover:bg-white/20 hover:text-white"
                onClick={toggleMute}
                aria-label={isMuted ? 'Unmute' : 'Mute'}
              >
                {isMuted || volume === 0 ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
              </Button>
              <input
                type="range"
                min="0"
                max="1"
                step="0.1"
                value={isMuted ? 0 : volume}
                onChange={(e) => {
                  const vol = parseFloat(e.target.value)
                  if (videoRef.current) {
                    videoRef.current.volume = vol
                    videoRef.current.muted = vol === 0
                    setVolume(vol)
                    setIsMuted(vol === 0)
                  }
                }}
                className="hidden sm:block w-20 h-1 bg-white/20 rounded-lg appearance-none accent-primary cursor-pointer"
                aria-label="Volume"
              />
            </div>

            {hasSubtitles && (
              <Button
                variant="ghost"
                size="icon"
                className={cn(
                  'h-9 w-9 sm:h-10 sm:w-10 text-white hover:bg-white/20 hover:text-white font-bold text-xs',
                  captionsEnabled && 'bg-primary text-primary-foreground hover:bg-primary-hover hover:text-primary-foreground'
                )}
                onClick={toggleCaptions}
                aria-label={captionsEnabled ? 'Turn captions off' : 'Turn captions on'}
                title={captionsEnabled ? 'Captions on' : 'Captions off'}
              >
                CC
              </Button>
            )}

            {/* Fullscreen - FIRST */}
            <Button
              variant="ghost"
              size="icon"
              className="h-9 w-9 sm:h-10 sm:w-10 text-white hover:bg-white/20 hover:text-white"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            >
              {isFullscreen ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
            </Button>

            {/* Picture-in-Picture */}
            <Button
              variant="ghost"
              size="icon"
              className={cn(
                'h-9 w-9 sm:h-10 sm:w-10 text-white hover:bg-white/20 hover:text-white',
                isPiPActive && 'bg-primary text-primary-foreground hover:bg-primary-hover hover:text-primary-foreground'
              )}
              onClick={togglePictureInPicture}
              disabled={!isPiPSupported}
              aria-label={isPiPActive ? 'Exit Picture-in-Picture' : 'Picture-in-Picture'}
              title={isPiPSupported ? 'Toggle Picture-in-Picture (I)' : 'Picture-in-Picture not supported'}
            >
              <PictureInPicture2 className="h-5 w-5" />
            </Button>

            {/* Settings Menu (3-dot) - Speed + Shortcuts */}
            <div className="relative" ref={settingsMenuRef}>
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9 sm:h-10 sm:w-10 text-white hover:bg-white/20 hover:text-white"
                onClick={() => setShowSettingsMenu(!showSettingsMenu)}
                aria-label="Settings"
                aria-expanded={showSettingsMenu}
              >
                <svg className="h-5 w-5" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="1"></circle>
                  <circle cx="19" cy="12" r="1"></circle>
                  <circle cx="5" cy="12" r="1"></circle>
                </svg>
              </Button>

              {showSettingsMenu && (
                <div
                  className="absolute bottom-full right-0 mb-2 w-52 rounded-lg border border-white/20 bg-zinc-900 p-2 text-white shadow-md z-20"
                  role="menu"
                >
                  <div className="px-3 py-2 text-xs font-semibold text-white/60 uppercase tracking-wider">Speed</div>
                  {playbackRates.map((rate) => (
                    <Button variant="ghost"
                      key={rate}
                      onClick={() => {
                        if (videoRef.current) {
                          videoRef.current.playbackRate = rate
                        }
                        setPlaybackRate(rate)
                        setShowSettingsMenu(false)
                      }}
                      className={`h-auto w-full justify-between px-3 py-2 text-sm text-white hover:bg-white/10 hover:text-white rounded-md ${playbackRate === rate ? 'bg-white/10 text-white' : ''}`}
                      role="menuitemradio"
                      aria-checked={playbackRate === rate}
                    >
                      <span>{rate}x</span>
                      {playbackRate === rate && <Check className="h-4 w-4" />}
                    </Button>
                  ))}
                  {subtitles && subtitles.length > 0 && (
                    <>
                      <hr className="border-white/20 my-1" />
                      <div className="px-3 py-2 text-xs font-semibold text-white/60 uppercase tracking-wider">Subtitles</div>
                      <Button variant="ghost"
                        onClick={() => {
                          setSelectedSubtitle('off')
                          setShowSettingsMenu(false)
                        }}
                        className={`h-auto w-full justify-between px-3 py-2 text-sm text-white hover:bg-white/10 hover:text-white rounded-md ${selectedSubtitle === 'off' ? 'bg-white/10 text-white' : ''}`}
                        role="menuitemradio"
                        aria-checked={selectedSubtitle === 'off'}
                      >
                        <span>Off</span>
                        {selectedSubtitle === 'off' && <Check className="h-4 w-4" />}
                      </Button>
                      {subtitles.map((track, index) => (
                        <Button variant="ghost"
                          key={`${track.srcLang}-${track.src}`}
                          onClick={() => {
                            setSelectedSubtitle(index)
                            setShowSettingsMenu(false)
                          }}
                          className={`h-auto w-full justify-between px-3 py-2 text-sm text-white hover:bg-white/10 hover:text-white rounded-md ${selectedSubtitle === index ? 'bg-white/10 text-white' : ''}`}
                          role="menuitemradio"
                          aria-checked={selectedSubtitle === index}
                        >
                          <span className="truncate">{track.label}</span>
                          {selectedSubtitle === index && <Check className="h-4 w-4 shrink-0" />}
                        </Button>
                      ))}
                    </>
                  )}
                  <hr className="border-white/20 my-1" />
                  <Button variant="ghost"
                    onClick={() => { setShowSettingsMenu(false); setShowShortcuts(true) }}
                    className="h-auto w-full justify-between px-3 py-2 text-sm text-white hover:bg-white/10 hover:text-white rounded-md"
                    role="menuitem"
                  >
                    <span>Keyboard Shortcuts</span>
                    <HelpCircle className="h-4 w-4" />
                  </Button>
                  <hr className="border-white/20 my-1" />
                  <Button variant="ghost"
                    onClick={() => setShowSettingsMenu(false)}
                    className="w-full flex items-center justify-center px-3 py-2 text-sm h-auto text-white/70 hover:bg-white/10 hover:text-white rounded-md"
                    role="menuitem"
                  >
                    Close
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>}

      {!endScreenVisible && useCustomControls && <KeyboardShortcutsOverlay isOpen={showShortcuts} onClose={() => setShowShortcuts(false)} />}
    </div>
    {offlineLesson && <SaveOfflineVideo key={offlineLesson.id} lesson={offlineLesson} src={playbackSrc} playerType={playerType}
      tracks={(subtitles || []).map((track, index) => ({ ...track, default: index === selectedSubtitle }))} />}
    {lessonId && <LessonAudioEnhancement state={enhancedAudio} selected={usingEnhancedAudio}
      onSelect={enhanced => {
        const next = enhanced ? enhancedVideo?.url ?? null : null
        if (next === selectedAudioUrl) return
        prepareSourceChange()
        setSelectedAudioUrl(next)
      }} />}
    </>
  )
}
