export interface SelectableSubtitle {
  src: string
  srcLang: string
  default?: boolean
}

export type SubtitleSelection = number | 'off'

function identity(track: SelectableSubtitle): string {
  // Regeneration replaces the content version, while preserving the user's track choice.
  if (/^\/api\/lesson\/[^/]+\/transcript\/subtitles\.vtt(?:\?|$)/.test(track.src)) {
    const url = new URL(track.src, 'http://offlineacademy.local')
    url.searchParams.delete('v')
    return `${track.srcLang}:${url.pathname}${url.search}`
  }
  return `${track.srcLang}:${track.src}`
}

export function reconcileSubtitleSelection(
  selected: SubtitleSelection,
  previous: readonly SelectableSubtitle[] | undefined,
  next: readonly SelectableSubtitle[] | undefined,
  mediaChanged = false,
): SubtitleSelection {
  if (mediaChanged) {
    const initial = next?.findIndex(track => track.default) ?? -1
    return initial >= 0 ? initial : 'off'
  }
  if (selected === 'off') return 'off'
  const previousTrack = previous?.[selected]
  if (!previousTrack) return 'off'
  const found = next?.findIndex(track => identity(track) === identity(previousTrack)) ?? -1
  return found >= 0 ? found : 'off'
}
