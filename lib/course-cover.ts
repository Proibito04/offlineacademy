// Shared by the preview, default covers and server. All artwork is generated offline.
export const COVER_STYLES = [
  { value: 'connections', label: 'Connections' },
  { value: 'orbit', label: 'Orbit' },
  { value: 'landscape', label: 'Landscape' },
  { value: 'waves', label: 'Waves' },
] as const

export const COVER_PALETTES = [
  { value: 'emerald', label: 'Emerald', background: '#062f36', mid: '#086f70', accent: '#54efd0', highlight: '#c6ffee' },
  { value: 'ocean', label: 'Ocean', background: '#10254d', mid: '#2459b5', accent: '#61d9ff', highlight: '#d4f4ff' },
  { value: 'violet', label: 'Violet', background: '#291c50', mid: '#7044af', accent: '#d5abff', highlight: '#f1e2ff' },
  { value: 'sunset', label: 'Sunset', background: '#522642', mid: '#b64f50', accent: '#ffbe77', highlight: '#ffe9c7' },
  { value: 'rose', label: 'Rose', background: '#461b3c', mid: '#a73471', accent: '#ff91c5', highlight: '#ffe0ef' },
] as const

export type CoverStyle = typeof COVER_STYLES[number]['value']
export type CoverPalette = typeof COVER_PALETTES[number]['value']
export type CourseCoverOptions = {
  style: CoverStyle
  palette: CoverPalette
  seed: number
  showTitle: boolean
}

function hashText(text: string) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return hash >>> 0
}

export function getDefaultCoverOptions(title: string): CourseCoverOptions {
  const hash = hashText(title)
  const name = title.toLowerCase()
  let style: CoverStyle = COVER_STYLES[hash % COVER_STYLES.length].value
  if (/network|wireless|cloud|computer|security|crypto|\biss\b/.test(name)) style = 'connections'
  else if (/language|french|italian|english|road|\ba[12]\b|\bb[12]\b/.test(name)) style = 'landscape'
  else if (/space|astro|science|physics/.test(name)) style = 'orbit'
  return { style, palette: COVER_PALETTES[(hash >>> 4) % COVER_PALETTES.length].value, seed: hash % 2147483647, showTitle: true }
}

export function courseCoverApiPath(slug: string) {
  return `/api/courses/${encodeURIComponent(slug)}/cover`
}

export function hasCustomCourseCover(course: { slug: string; thumbnail?: string | null }) {
  const path = courseCoverApiPath(course.slug)
  return course.thumbnail === path || Boolean(course.thumbnail?.startsWith(`${path}?`))
}

function escapeXml(text: string) {
  return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[char]!))
}

function titleLines(title: string) {
  const words = title.trim().replace(/\s+/g, ' ').split(' ')
  const lines = ['']
  for (const word of words) {
    const index = lines.length - 1
    if (lines[index] && `${lines[index]} ${word}`.length > 28) {
      if (lines.length === 2) {
        lines[index] = lines[index].slice(0, 26).trimEnd() + '…'
        break
      }
      lines.push(word.length > 28 ? word.slice(0, 27) + '…' : word)
    } else {
      lines[index] = `${lines[index]} ${word}`.trim().slice(0, 28)
    }
  }
  return lines
}

export function generateCourseCoverSvg(title: string, options = getDefaultCoverOptions(title)) {
  const palette = COVER_PALETTES.find(item => item.value === options.palette) || COVER_PALETTES[0]
  const { background, mid, accent, highlight } = palette
  let state = options.seed >>> 0
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
  const n = (min: number, max: number) => Math.round(min + random() * (max - min))
  const stars = Array.from({ length: 38 }, () => `<circle cx="${n(35, 1250)}" cy="${n(25, 680)}" r="${n(1, 3)}" fill="${highlight}" opacity="${(0.1 + random() * 0.35).toFixed(2)}"/>`).join('')
  let artwork = ''

  if (options.style === 'connections') {
    const nodes = Array.from({ length: 15 }, (_, i) => ({
      x: n(420, 1210), y: n(65, 580), r: i % 4 === 0 ? n(14, 22) : n(5, 10),
    }))
    const lines = nodes.flatMap((node, i) => nodes.slice(i + 1).filter(other => Math.hypot(node.x - other.x, node.y - other.y) < 310)
      .map(other => `<path d="M${node.x} ${node.y}L${other.x} ${other.y}" stroke="${accent}" stroke-width="2" opacity=".3"/>`)).join('')
    artwork = `<circle cx="925" cy="285" r="315" fill="${mid}" opacity=".24"/>
      <path d="M400 130H1220M400 250H1220M400 370H1220M400 490H1220M520 50V610M680 50V610M840 50V610M1000 50V610M1160 50V610" stroke="${highlight}" stroke-width="1" opacity=".055"/>
      ${lines}${nodes.map(node => `<circle cx="${node.x}" cy="${node.y}" r="${node.r * 2.8}" fill="${accent}" opacity=".07"/><circle cx="${node.x}" cy="${node.y}" r="${node.r}" fill="${background}" stroke="${accent}" stroke-width="3"/><circle cx="${node.x}" cy="${node.y}" r="${Math.max(2, node.r / 3)}" fill="${highlight}"/>`).join('')}`
  } else if (options.style === 'orbit') {
    const x = n(810, 960), y = n(265, 350), radius = n(120, 165), rotation = n(-40, -15)
    artwork = `<circle cx="${x}" cy="${y}" r="${radius + 100}" fill="${accent}" opacity=".045"/>
      <circle cx="${x}" cy="${y}" r="${radius + 45}" fill="${accent}" opacity=".06"/>
      <g transform="rotate(${rotation} ${x} ${y})" fill="none" stroke="${accent}">
        <ellipse cx="${x}" cy="${y}" rx="350" ry="130" opacity=".45"/>
        <ellipse cx="${x}" cy="${y}" rx="420" ry="205" opacity=".2"/>
      </g>
      <circle cx="${x}" cy="${y}" r="${radius}" fill="url(#sphere)"/>
      <path d="M${x - 100} ${y + 30}Q${x} ${y - 20} ${x + 110} ${y + 40}M${x - 80} ${y + 70}Q${x} ${y + 25} ${x + 80} ${y + 75}" fill="none" stroke="${highlight}" stroke-width="2" opacity=".15"/>
      <circle cx="${x - 305}" cy="${y + 160}" r="18" fill="${highlight}"/>
      <circle cx="${x + 300}" cy="${y - 170}" r="8" fill="${accent}"/>`
  } else if (options.style === 'landscape') {
    const sunX = n(800, 1040), sunY = n(180, 265), peak = n(650, 850)
    artwork = `<circle cx="${sunX}" cy="${sunY}" r="155" fill="${accent}" opacity=".06"/>
      <circle cx="${sunX}" cy="${sunY}" r="112" fill="${accent}" opacity=".12"/>
      <circle cx="${sunX}" cy="${sunY}" r="80" fill="${highlight}" opacity=".9"/>
      <path d="M0 440L200 340L350 410L${peak} 220L1010 370L1140 270L1280 350V720H0Z" fill="${mid}"/>
      <path d="M0 530Q220 310 490 470T950 430T1350 390V720H0Z" fill="${accent}" opacity=".4"/>
      <path d="M0 550Q280 420 530 570T1040 490T1350 490V720H0Z" fill="${background}" opacity=".8"/>
      <path d="M740 740C1050 600 690 560 940 440C800 565 1230 590 970 740" fill="${highlight}" opacity=".17"/>`
  } else {
    artwork = Array.from({ length: 10 }, (_, i) => {
      const y = 85 + i * 61, bend = n(30, 160)
      return `<path d="M300 ${y + 180}C570 ${y + bend} 670 ${y - 190} 900 ${y - 80}S1180 ${y + 30} 1370 ${y - 180}" fill="none" stroke="${i % 3 === 0 ? highlight : accent}" stroke-width="${i % 3 === 0 ? 3 : 25}" opacity="${i % 3 === 0 ? '.45' : '.13'}"/>`
    }).join('')
  }

  const lines = titleLines(title)
  const titleMarkup = options.showTitle ? `<rect x="64" y="${lines.length > 1 ? 486 : 548}" width="44" height="5" rx="2.5" fill="${accent}"/>
    <text fill="white" font-family="Arial, Helvetica, sans-serif" font-size="58" font-weight="700" letter-spacing="-1.5">
      ${lines.map((line, i) => `<tspan x="60" y="${(lines.length > 1 ? 565 : 627) + i * 65}">${escapeXml(line)}</tspan>`).join('')}
    </text>` : ''

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
    <title>${escapeXml(title)}</title>
    <defs>
      <linearGradient id="background" x2="1" y2="1"><stop stop-color="${background}"/><stop offset="1" stop-color="${mid}"/></linearGradient>
      <radialGradient id="sphere" cx=".3" cy=".2" r=".85"><stop stop-color="${highlight}"/><stop offset=".35" stop-color="${accent}"/><stop offset="1" stop-color="${mid}"/></radialGradient>
      <linearGradient id="shade" x1="0" y1="1" x2=".85" y2="0"><stop stop-color="${background}" stop-opacity=".95"/><stop offset=".65" stop-color="${background}" stop-opacity="0"/></linearGradient>
    </defs>
    <rect width="1280" height="720" fill="url(#background)"/>${stars}${artwork}
    <rect width="1280" height="720" fill="url(#shade)"/>${titleMarkup}
  </svg>`
}

export function generateCourseCoverDataUrl(title: string, options = getDefaultCoverOptions(title)) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(generateCourseCoverSvg(title, options))}`
}
