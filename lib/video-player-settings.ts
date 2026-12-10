export const VIDEO_PLAYER_TYPES = ['custom', 'native', 'videojs'] as const

export type VideoPlayerType = (typeof VIDEO_PLAYER_TYPES)[number]

export function getVideoPlayerType(value: unknown): VideoPlayerType {
  return value === 'native' || value === 'videojs' ? value : 'custom'
}
