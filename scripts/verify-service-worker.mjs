import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8')
const origin = 'http://localhost:6969'

function createWorker(fetchResponse) {
  const handlers = new Map()
  const storedResponses = new Map()
  const stores = new Map([['oa-v6', storedResponses], ['unrelated-app', new Map()]])
  const requests = []
  let claimed = false
  runInNewContext(source, {
    URL, Response, console: { log() {} },
    self: {
      location: { origin },
      addEventListener: (name, handler) => handlers.set(name, handler),
      clients: { claim: async () => { claimed = true } },
      skipWaiting() {},
    },
    fetch: async (request, options) => {
      requests.push({ request, options })
      return fetchResponse(request)
    },
    caches: {
      keys: async () => [...stores.keys()],
      delete: async key => stores.delete(key),
      open: async key => {
        if (!stores.has(key)) stores.set(key, storedResponses)
        const store = stores.get(key)
        return {
          match: async request => store.get(request.url)?.clone(),
          put: async (request, response) => {
            assert.equal(request.method, 'GET', 'Mutations must never be cached')
            store.set(request.url, response)
          },
        }
      },
    },
  })
  return {
    requests, storedResponses, stores,
    get claimed() { return claimed },
    fetch(path, method = 'GET', headers = {}) {
      let response
      handlers.get('fetch')({
        request: new Request(origin + path, { method, headers }),
        respondWith: value => { response = value },
      })
      return response
    },
    activate() {
      let done
      handlers.get('activate')({ waitUntil: value => { done = value } })
      return done
    },
  }
}

test('a successful scan returns its live result without caching the POST', async () => {
  const result = { success: true, coursesUpdated: 4 }
  const worker = createWorker(() => Response.json(result))
  assert.deepEqual(await (await worker.fetch('/api/scan', 'POST')).json(), result)
  assert.equal(worker.storedResponses.size, 0)
  assert.equal(worker.requests[0].options.cache, 'no-store')
})

test('an unreachable scan returns a readable JSON error', async () => {
  const worker = createWorker(() => { throw new TypeError('Failed to fetch') })
  const response = await worker.fetch('/api/scan', 'POST')
  assert.equal(response.status, 503)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const result = await response.json()
  assert.equal(result.success, false)
  assert.match(result.error, /server is running/)
  assert.equal(worker.storedResponses.size, 0)
})

test('settings use the live directory even when an old directory was cached', async () => {
  const worker = createWorker(() => Response.json({ coursesRoot: '/app/courses' }))
  worker.storedResponses.set(origin + '/api/settings', Response.json({ coursesRoot: './My_Courses' }))
  const result = await (await worker.fetch('/api/settings')).json()
  assert.equal(result.coursesRoot, '/app/courses')
  assert.equal(worker.requests[0].options.cache, 'no-store')
})

test('offline settings fail clearly instead of displaying a stale directory', async () => {
  const worker = createWorker(() => { throw new TypeError('Failed to fetch') })
  worker.storedResponses.set(origin + '/api/settings', Response.json({ coursesRoot: './My_Courses' }))
  const response = await worker.fetch('/api/settings')
  assert.equal(response.status, 503)
  assert.equal((await response.json()).coursesRoot, undefined)
})

test('server errors reach the client unchanged', async () => {
  const worker = createWorker(() => Response.json({ error: 'Database unavailable' }, { status: 500 }))
  const response = await worker.fetch('/api/scan', 'POST')
  assert.equal(response.status, 500)
  assert.equal((await response.json()).error, 'Database unavailable')
})

test('activation clears obsolete app caches and takes control of open pages', async () => {
  const worker = createWorker(() => new Response('asset'))
  await worker.fetch('/icon-192.png')
  await worker.activate()
  assert.equal(worker.stores.has('oa-v6'), false)
  assert.equal(worker.stores.has('unrelated-app'), true)
  assert.equal(worker.stores.size, 2)
  assert.equal(worker.claimed, true)
})

test('non-API mutations bypass the cache', () => {
  const worker = createWorker(() => new Response('mutation'))
  assert.equal(worker.fetch('/action', 'POST'), undefined)
  assert.equal(worker.requests.length, 0)
  assert.equal(worker.storedResponses.size, 0)
})

test('video, subtitle and image files bypass the service worker entirely', () => {
  const worker = createWorker(() => { throw new Error('Media must use the browser network stack') })
  for (const path of ['/api/files/course/video.mp4', '/api/files/course/subtitle.srt', '/api/files/course/cover.png']) {
    assert.equal(worker.fetch(path), undefined)
  }
  assert.equal(worker.requests.length, 0)
  assert.equal(worker.storedResponses.size, 0)
})

test('range requests bypass both the API fallback and offline cache', () => {
  const worker = createWorker(() => { throw new Error('Range requests must be passed through') })
  assert.equal(worker.fetch('/api/files/course/video.mp4', 'GET', { Range: 'bytes=0-1' }), undefined)
  assert.equal(worker.fetch('/media/lesson.mp4', 'GET', { Range: 'bytes=-1024' }), undefined)
  assert.equal(worker.requests.length, 0)
})

test('lesson uploads retain native browser progress without a worker fetch', () => {
  const worker = createWorker(() => { throw new Error('Uploads must use the browser network stack') })
  for (const [path, method] of [
    ['/api/courses/course/lessons?fileName=lecture.mp4', 'POST'],
    ['/api/courses/course/lessons/uploads', 'POST'],
    ['/api/courses/course/lessons/uploads/session?offset=8388608', 'PUT'],
    ['/api/courses/course/lessons/uploads/session', 'DELETE'],
  ]) assert.equal(worker.fetch(path, method), undefined)
  assert.equal(worker.requests.length, 0)
  assert.equal(worker.storedResponses.size, 0)
})
