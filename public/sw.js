// OfflineAcademy Service Worker v7 — Keep API requests live and failures readable
// Logs to console so you can verify it's controlling the page

const CACHE = "oa-v7"
const ASSETS = [
  '/',
  '/site.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
]

self.addEventListener('install', e => {
  console.log('[SW] Installing')
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)))
  self.skipWaiting()
})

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
  console.log('[SW] Fetch:', url.pathname)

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

  // Never cache Next.js runtime/dev chunks or HMR/RSC payloads. Stale chunks can keep old runtime errors alive.
  if (
    url.pathname === '/sw.js' ||
    url.pathname.startsWith('/_next/') ||
    url.pathname === '/__nextjs_original-stack-frame' ||
    url.pathname === '/__nextjs_launch-editor'
  ) {
    e.respondWith(fetch(e.request))
    return
  }

  // Keep analytics fully live while debugging/runtime data is dynamic.
  if (url.pathname === '/analytics') {
    e.respondWith(fetch(e.request))
    return
  }

  // Navigation (main page) — network first, cache fallback
  if (e.request.mode === 'navigate') {
    e.respondWith(networkFirst(e.request))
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
  if (e.data === 'get-diagnostic') {
    e.ports[0].postMessage({
      cache: CACHE,
      controlling: self.clients.claim,
      timestamp: Date.now()
    })
  }
})

console.log('[SW] Loaded - version 7')
