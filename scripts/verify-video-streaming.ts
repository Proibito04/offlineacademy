import assert from 'node:assert/strict'
import { mkdtemp, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import { GET, HEAD } from '@/app/api/files/[...path]/route'

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'offlineacademy-stream-'))
  const previousRoot = process.env.COURSES_ROOT
  process.env.COURSES_ROOT = root
  const bytes = Buffer.alloc(2 * 1024 * 1024)
  for (let index = 0; index < bytes.length; index++) bytes[index] = index % 251

  function request(path: string[], range?: string, method = 'GET', signal?: AbortSignal) {
    return new NextRequest('http://localhost/api/files/' + path.map(encodeURIComponent).join('/'), {
      method, headers: range ? { Range: range } : {}, signal,
    })
  }

  async function serve(path: string[], range?: string, method = 'GET', signal?: AbortSignal) {
    return (method === 'HEAD' ? HEAD : GET)(request(path, range, method, signal), { params: Promise.resolve({ path }) })
  }

  try {
    await writeFile(join(root, 'vidéo lesson.mp4'), bytes)
    await writeFile(join(root, 'empty.mp4'), '')
    await writeFile(join(root, 'lesson.srt'), '1\n00:00:01,000 --> 00:00:02,000\nHello\n')
    await symlink('/etc/passwd', join(root, 'outside.txt'))
    const path = ['vidéo lesson.mp4']

    const full = await serve(path)
    assert.equal(full.status, 200)
    assert.equal(full.headers.get('content-type'), 'video/mp4')
    assert.equal(full.headers.get('accept-ranges'), 'bytes')
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes)

    for (const [range, start, end] of [
      ['bytes=0-1', 0, 1], ['bytes=11-31', 11, 31],
      ['bytes=-19', bytes.length - 19, bytes.length - 1],
      [`bytes=${bytes.length - 21}-`, bytes.length - 21, bytes.length - 1],
      [`bytes=${bytes.length - 4}-${bytes.length + 100}`, bytes.length - 4, bytes.length - 1],
    ] as const) {
      const response = await serve(path, range)
      assert.equal(response.status, 206, range)
      assert.equal(response.headers.get('content-range'), `bytes ${start}-${end}/${bytes.length}`)
      assert.equal(response.headers.get('content-length'), String(end - start + 1))
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(start, end + 1))
    }

    for (const range of ['bytes=-0', 'bytes=-99999999999999999999', `bytes=${bytes.length}-`, 'bytes=5-2', 'bytes=-', 'bytes=0-1,5-7']) {
      const response = await serve(path, range)
      assert.equal(response.status, 416, range)
      assert.equal(response.headers.get('content-range'), `bytes */${bytes.length}`)
    }

    const head = await serve(path, 'bytes=0-1', 'HEAD')
    assert.equal(head.status, 200)
    assert.equal(head.body, null)
    assert.equal(head.headers.get('content-length'), String(bytes.length))
    assert.equal((await serve(['missing.mp4'])).status, 404)
    assert.equal((await serve(['outside.txt'])).status, 403)
    assert.equal((await serve(['..', 'outside.txt'])).status, 403)
    const empty = await serve(['empty.mp4'])
    assert.equal(empty.status, 200)
    assert.equal(await empty.text(), '')
    assert.equal((await serve(['empty.mp4'], 'bytes=0-')).status, 416)

    const subtitles = await serve(['lesson.srt'])
    assert.match(await subtitles.text(), /^WEBVTT/)
    const subtitleHead = await serve(['lesson.srt'], undefined, 'HEAD')
    assert.equal(subtitleHead.body, null)
    assert.equal(subtitleHead.headers.get('content-type'), 'text/vtt; charset=utf-8')

    const cancelled = await serve(path)
    const reader = cancelled.body!.getReader()
    assert.equal((await reader.read()).done, false)
    await reader.cancel()
    const controller = new AbortController()
    const aborted = await serve(path, undefined, 'GET', controller.signal)
    const abortReader = aborted.body!.getReader()
    await abortReader.read()
    controller.abort()
    await assert.rejects(async () => { while (!(await abortReader.read()).done) {} }, { name: 'AbortError' })
    const afterAbort = await serve(path, 'bytes=0-1')
    assert.equal(afterAbort.status, 206)
    assert.equal((await afterAbort.arrayBuffer()).byteLength, 2)

    // Navigation can cancel the response while its request signal also aborts.
    // Repeated overlapping reads expose adapter races that a small range misses.
    for (let attempt = 0; attempt < 20; attempt++) {
      const abort = new AbortController()
      const response = await serve(path, undefined, 'GET', abort.signal)
      const reader = response.body!.getReader()
      await reader.read()
      const pending = reader.read()
      const cancelled = reader.cancel()
      abort.abort()
      await Promise.all([pending, cancelled])
    }
    console.log('Video streaming passed: complete files, byte ranges, HEAD, subtitles, path checks and cancellation.')
  } finally {
    if (previousRoot === undefined) delete process.env.COURSES_ROOT
    else process.env.COURSES_ROOT = previousRoot
    await rm(root, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
