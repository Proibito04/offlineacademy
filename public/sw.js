// Downloaded videos live in IndexedDB, independently of this build cache.

const CACHE = "oa-v11"
const DOWNLOADS = '/downloads'
const ASSETS = [
  '/site.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
]

self.addEventListener('install', e => {
  console.log('[SW] Installing')
  e.waitUntil(installDownloadsPlayer().then(() => self.skipWaiting()))
})

async function installDownloadsPlayer() {
  const cache = await caches.open(CACHE)
  const page = await fetch(DOWNLOADS, { cache: 'reload' })
  if (!page.ok || !page.headers.get('Content-Type')?.includes('text/html')) throw new Error('Downloads page unavailable')
  const html = await page.clone().text()
  // Next emits the scripts, stylesheets and preloaded font for this static
  // route in its HTML. Pin them with the document so a cold launch can hydrate.
  const assets = new Set(ASSETS)
  for (const tag of html.matchAll(/<(?:script|link)\b[^>]*>/gi)) {
    const path = /\b(?:src|href)="(\/_next\/static\/[^"]+)"/i.exec(tag[0])?.[1]
    if (path) assets.add(path.replaceAll('&amp;', '&'))
  }
  if (assets.size === ASSETS.length) throw new Error('Downloads player assets unavailable')
  await cache.addAll([...assets].map(path => new Request(new URL(path, self.location.origin), { cache: 'reload' })))
  await cache.put(DOWNLOADS, page)
}

self.addEventListener('activate', e => {
  console.log('[SW] Activating')
  e.waitUntil(
    caches.keys().then(keys => 
      Promise.all(keys.filter(k => k.startsWith('oa-') && k !== CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url)

  // Let the browser handle OAuth form redirects, cookies, and the loopback callback.
  if (e.request.mode === 'navigate' && (url.pathname === '/api/chatgpt' || url.pathname === '/api/chatgpt/callback')) return

  // Fetching an XHR upload through a worker hides native upload progress events.
  // Let lesson videos and their chunks use the browser's network stack directly.
  if (e.request.method !== 'GET' && e.request.method !== 'HEAD' &&
    /^\/api\/courses\/[^/]+\/lessons(?:\/uploads(?:\/[^/]+)?)?\/?$/.test(url.pathname)) return

  // Preserve native range requests, cancellation and HTTP caching for media.
  // A synthetic JSON fallback is not a valid video or subtitle response.
  if (
    url.pathname.startsWith('/api/files/') ||
    e.request.destination === 'video' ||
    e.request.destination === 'audio' ||
    e.request.headers.has('range')
  ) return

  // Settings and scan results must never come from an old offline cache.
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/')) {
    e.respondWith(fetch(e.request, { cache: 'no-store' }).catch(() => new Response(
      JSON.stringify({ error: 'Cannot reach OfflineAcademy. Check that the server is running, then try again.', offline: true, success: false }),
      { status: 503, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }
    )))
    return
  }

  // Cache Storage only supports GET requests.
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return

  // Only the Downloads build assets pinned at install can be served offline.
  if (url.pathname.startsWith('/_next/static/')) {
    e.respondWith(buildAsset(e.request))
    return
  }

  // Bypass runtime/dev requests and HMR payloads.
  if (
    url.pathname === '/sw.js' ||
    url.pathname.startsWith('/_next/') ||
    url.pathname === '/__nextjs_original-stack-frame' ||
    url.pathname === '/__nextjs_launch-editor'
  ) {
    e.respondWith(fetch(e.request))
    return
  }

  // A cached server-rendered watch page still needs live APIs. Route offline
  // launches and bookmarked lessons into the self-contained Downloads player.
  if (e.request.mode === 'navigate') {
    e.respondWith(navigate(e.request, url))
    return
  }

  if (url.pathname === '/analytics' || e.request.headers.has('rsc')) {
    e.respondWith(fetch(e.request))
    return
  }

  // Static assets — cache first
  if (ASSETS.some(a => url.pathname === a || url.pathname.endsWith('.png') || url.pathname.endsWith('.svg'))) {
    e.respondWith(cacheFirst(e.request))
    return
  }

  // Default: network first
  e.respondWith(networkFirst(e.request))
})

async function buildAsset(request) {
  const cached = await (await caches.open(CACHE)).match(request)
  if (cached?.headers.get('Cache-Control')?.includes('immutable')) return cached
  try {
    const response = await fetch(request)
    return response.ok ? response : cached || response
  } catch {
    return cached || Response.error()
  }
}

async function navigate(request, url) {
  try {
    // A warm HTTP cache could return the online library even in airplane mode.
    const response = await fetch(request, { cache: 'no-store' })
    if (response.status < 500) return response
  } catch {}
  if (url.pathname === DOWNLOADS || url.pathname === DOWNLOADS + '/') {
    return (await (await caches.open(CACHE)).match(DOWNLOADS)) || Response.error()
  }
  const fallback = new URL(DOWNLOADS, url.origin)
  const lesson = /^\/watch\/([^/]+)\/?$/.exec(url.pathname)
  if (lesson) fallback.searchParams.set('lesson', decodeURIComponent(lesson[1]))
  return Response.redirect(fallback.href, 302)
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE)
  const cached = await cache.match(req)
  if (cached) return cached
  try {
    const res = await fetch(req)
    if (res.ok) await cache.put(req, res.clone()).catch(() => {})
    return res
  } catch {
    return new Response('', {status:504})
  }
}

async function networkFirst(req) {
  const cache = await caches.open(CACHE)
  try {
    const res = await fetch(req)
    if (res.ok) await cache.put(req, res.clone()).catch(() => {})
    return res
  } catch {
    const cached = await cache.match(req)
    return cached || new Response('', {status:504})
  }
}

self.addEventListener('message', e => {
  if (e.data === 'check-downloads-player') {
    e.waitUntil(caches.open(CACHE).then(cache => cache.match(DOWNLOADS))
      .then(page => e.ports[0].postMessage(page ? 'ready' : 'unavailable')))
  }
  if (e.data === 'get-diagnostic') {
    e.ports[0].postMessage({
      cache: CACHE,
      controlling: self.clients.claim,
      timestamp: Date.now()
    })
  }
})

console.log('[SW] Loaded - version 11')
