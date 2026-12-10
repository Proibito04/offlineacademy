import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { enhanceVideoAudio } from '../lib/audio-enhancement.ts'
import { runMediaProcess } from '../lib/media-process.ts'

// Playwright is optional QA tooling, not a production dependency. Point
// PLAYWRIGHT_MODULE at an existing installation, or install it without saving.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const require = createRequire(import.meta.url)
const root = resolve('.')
const temporary = await mkdtemp(join(tmpdir(), 'offlineacademy-audio-player-'))
let browser, server
try {
  const source = join(temporary, 'lesson.mp4')
  const output = join(temporary, 'enhanced')
  await mkdir(output)
  await runMediaProcess(process.env.FFMPEG_PATH || 'ffmpeg', [
    '-nostdin', '-n', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=25:d=24',
    '-f', 'lavfi', '-i', 'sine=f=700:r=48000:d=24', '-c:v', 'libx264', '-threads', '1', '-c:a', 'aac', '-ac', '2', source,
  ])
  await enhanceVideoAudio(source, output)
  const entrypoint = join(temporary, 'player.mjs')
  await writeFile(entrypoint, `
    import React from ${JSON.stringify(require.resolve('react'))};
    import { createRoot } from ${JSON.stringify(require.resolve('react-dom/client'))};
    import { VideoPlayer } from ${JSON.stringify(join(root, 'components/VideoPlayer.tsx'))};
    createRoot(document.getElementById('root')).render(React.createElement(VideoPlayer, {
      lessonId: 'fixture', src: '/lesson.mp4', autoPlay: false,
      playerType: new URLSearchParams(location.search).get('player') || 'custom',
      subtitles: [{src:'/lesson.vtt',srcLang:'it',label:'Italiano',default:true}]
    }));
  `)
  const bundle = await Bun.build({
    entrypoints: [entrypoint], target: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  assert.ok(bundle.success, bundle.logs.map(String).join('\n'))
  const bundleBytes = new Uint8Array(await bundle.outputs[0].arrayBuffer())
  const original = await readFile(source)
  const enhanced = await readFile(join(output, 'video.mp4'))
  let status = 'not_generated', posts = 0, failVideo = false
  const state = () => ({ status, stale: false, error: status === 'failed' ? 'Errore di elaborazione. Riprova.' : null,
    video: status === 'ready' ? { url: '/improved.mp4', contentType: 'video/mp4' } : null,
    originalAudioUrl: status === 'ready' ? '/original.m4a' : null })
  server = createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname
    if (path === '/bundle.js') { response.setHeader('Content-Type', 'application/javascript; charset=utf-8'); response.end(bundleBytes) }
    else if (path === '/api/lesson/fixture/enhanced-audio') {
      if (request.method === 'POST') { posts++; status = 'queued'; response.statusCode = 202 }
      response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(state()))
    } else if (path === '/lesson.vtt') { response.setHeader('Content-Type', 'text/vtt'); response.end('WEBVTT\n\n00:00:00.000 --> 00:00:24.000\nTest subtitle\n') }
    else if (path === '/lesson.mp4' || path === '/improved.mp4') {
      if (path === '/improved.mp4' && failVideo) { response.statusCode = 404; response.end(); return }
      const media = path === '/lesson.mp4' ? original : enhanced
      const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || '')
      const start = match ? Number(match[1]) : 0
      const end = match?.[2] ? Math.min(Number(match[2]), media.length - 1) : media.length - 1
      response.setHeader('Content-Type', 'video/mp4'); response.setHeader('Accept-Ranges', 'bytes')
      if (match) { response.statusCode = 206; response.setHeader('Content-Range', `bytes ${start}-${end}/${media.length}`) }
      response.setHeader('Content-Length', end - start + 1); response.end(media.subarray(start, end + 1))
    } else { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end('<meta name="viewport" content="width=device-width"><div id="root"></div><script type="module" src="/bundle.js"></script>') }
  })
  await new Promise((accept, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', accept) })
  browser = await chromium.launch({ ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
    headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const base = `http://127.0.0.1:${server.address().port}`
  const ready = async (suffix = '') => page.waitForFunction(suffix => {
    const video = document.querySelector('video')
    return video && video.readyState >= (video.paused ? 1 : 3) && !video.seeking && (!suffix || video.currentSrc.endsWith(suffix))
  }, suffix, { timeout: 15_000 }).catch(async error => {
    console.error('Player diagnostics:', await page.evaluate(() => {
      const video = document.querySelector('video')
      return { html: document.body.innerHTML.slice(0, 1500), readyState: video?.readyState, seeking: video?.seeking, error: video?.error?.message,
        src: video?.currentSrc, paused: video?.paused, time: video?.currentTime }
    }), errors)
    throw error
  })
  const seek = async (time, playing = false, rate = 1) => {
    await page.locator('video').evaluate(async (video, { time, playing, rate }) => {
      video.pause(); video.playbackRate = rate; video.currentTime = time
      if (video.seeking) await new Promise(resolve => video.addEventListener('seeked', resolve, { once: true }))
      if (playing) await video.play()
    }, { time, playing, rate })
    await ready()
  }
  const snapshot = () => page.locator('video').evaluate(video => ({ time: video.currentTime, paused: video.paused,
    rate: video.playbackRate, muted: video.muted, volume: video.volume, src: video.currentSrc }))
  const select = async (enhanced, playing, time, rate) => {
    await page.getByRole('combobox', { name: 'Traccia audio' }).selectOption(enhanced ? 'enhanced' : 'original')
    await ready(enhanced ? '/improved.mp4' : '/lesson.mp4')
    const value = await snapshot()
    assert.equal(value.paused, !playing)
    assert.equal(value.rate, rate)
    assert.ok(Math.abs(value.time - time) < (playing ? 0.8 : 0.05), JSON.stringify(value))
    assert.equal(await page.locator('video').count(), 1)
    assert.equal(await page.locator('audio').count(), 0, 'Playback uses only the embedded audio in one video element')
  }
  await page.goto(base)
  await ready()
  await page.getByRole('button', { name: 'Migliora audio', exact: true }).waitFor({ state: 'visible' })
  await page.waitForFunction(() => ![...document.querySelectorAll('button')].find(button => button.textContent === 'Migliora audio')?.disabled)
  await page.getByRole('button', { name: 'Migliora audio', exact: true }).evaluate(button => { button.click(); button.click() })
  await page.getByRole('button', { name: 'Elaborazione…', exact: true }).waitFor()
  assert.equal(posts, 1)
  assert.equal(await page.getByRole('button', { name: 'Elaborazione…', exact: true }).isDisabled(), true)
  await seek(2, true)
  await page.reload()
  await page.getByRole('button', { name: 'Elaborazione…', exact: true }).waitFor()
  assert.equal(posts, 1, 'Reopening a queued lesson must not submit another job')
  status = 'ready'
  await page.getByRole('combobox', { name: 'Traccia audio' }).waitFor()
  assert.equal(await page.getByRole('combobox', { name: 'Traccia audio' }).inputValue(), 'original')
  assert.ok((await snapshot()).src.endsWith('/lesson.mp4'), 'Ready does not change the source without user choice')
  await page.getByRole('link', { name: 'Scarica audio originale' }).waitFor()

  await seek(3.25, false, 1.5)
  await page.locator('video').evaluate(video => { video.volume = 0.3; video.muted = true })
  await select(true, false, 3.25, 1.5)
  let value = await snapshot()
  assert.equal(value.muted, true); assert.ok(Math.abs(value.volume - 0.3) < 0.001)
  await page.waitForTimeout(300)
  assert.equal((await snapshot()).paused, true, 'A paused source switch must stay paused')
  await seek(9.4, false, 1.25)
  await select(false, false, 9.4, 1.25)
  assert.equal(await page.locator('video').evaluate(video => video.textTracks[0].mode), 'showing')
  await seek(5, true, 1.5)
  value = await snapshot()
  await select(true, true, value.time, 1.5)
  await seek(12, true, 2)
  value = await snapshot()
  await select(false, true, value.time, 2)
  await page.locator('video').evaluate(video => video.pause())

  // The generated video can disappear independently of the source. Falling
  // back after metadata/retry failures must keep the last usable timestamp.
  await seek(7.3, false, 1.25)
  failVideo = true
  await page.getByRole('combobox', { name: 'Traccia audio' }).selectOption('enhanced')
  await page.getByRole('button', { name: 'Retry video', exact: true }).waitFor({ timeout: 15_000 })
  await select(false, false, 7.3, 1.25)
  failVideo = false

  await seek(23.8, true, 2)
  await page.waitForFunction(() => document.querySelector('video')?.ended)
  const ended = await snapshot()
  await select(true, false, ended.time, 2)
  await page.reload()
  await page.getByRole('combobox', { name: 'Traccia audio' }).waitFor()
  assert.equal(await page.getByRole('combobox', { name: 'Traccia audio' }).inputValue(), 'original')

  status = 'failed'
  await page.reload()
  await page.getByRole('alert').filter({ hasText: 'Errore di elaborazione' }).waitFor()
  await page.getByRole('button', { name: 'Riprova miglioramento audio' }).click()
  await page.getByRole('button', { name: 'Elaborazione…', exact: true }).waitFor()
  assert.equal(posts, 2)
  status = 'ready'
  await page.goto(base + '?player=native')
  await page.getByRole('combobox', { name: 'Traccia audio' }).waitFor()
  await ready()
  assert.equal(await page.locator('video').evaluate(video => video.controls), true)
  await seek(4.2, false, 1.5)
  await select(true, false, 4.2, 1.5)
  await seek(8.1, true, 1.25)
  value = await snapshot()
  await select(false, true, value.time, 1.25)
  for (const player of ['custom', 'videojs']) {
    await page.goto(base + '?player=' + player)
    await ready()
    if (player === 'videojs') {
      const skin = page.locator('video-skin')
      await skin.getByRole('button', { name: 'Play', exact: true }).first().click()
      await page.waitForFunction(() => !document.querySelector('video').paused)
      await skin.getByRole('button', { name: 'Pause', exact: true }).first().focus()
    }
    await seek(3, false, 1.5)
    await page.keyboard.press('ArrowRight')
    await ready()
    assert.equal((await snapshot()).time, 8)
    await page.keyboard.press('Space')
    await page.waitForFunction(() => !document.querySelector('video').paused)
    await page.keyboard.down('Space')
    await page.waitForFunction(() => document.querySelector('video').playbackRate === 2)
    await page.keyboard.down('Space') // repeated keydown
    await page.keyboard.up('Space')
    value = await snapshot()
    assert.equal(value.rate, 1.5)
    assert.equal(value.paused, false)
    await page.keyboard.press('Space')
    assert.equal((await snapshot()).paused, true)
    await page.keyboard.down('Space')
    await page.waitForFunction(() => {
      const video = document.querySelector('video')
      return !video.paused && video.playbackRate === 2
    })
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await page.keyboard.up('Space')
    value = await snapshot()
    assert.equal(value.rate, 1.5)
    assert.equal(value.paused, true)
    if (player === 'videojs') {
      await page.locator('video-skin media-time-slider [role="slider"]').first().focus()
      await seek(9)
      await page.keyboard.press('ArrowRight')
      await ready()
      assert.equal((await snapshot()).time, 14)
    }
    await seek(23)
    await page.keyboard.press('ArrowRight')
    await ready()
    assert.equal((await snapshot()).time, 24)
    if (player === 'videojs') {
      await seek(5, false, 1.25)
      await select(true, false, 5, 1.25)
      assert.equal(await page.locator('video').evaluate(video => video.textTracks[0].mode), 'showing')
    }
  }
  assert.deepEqual(errors, [])
  console.log('Chromium passed for custom, native and Video.js playback, audio switching, captions, five-second seek and Space tap/hold.')
} finally {
  await browser?.close()
  if (server) await new Promise(resolve => server.close(resolve))
  await rm(temporary, { recursive: true, force: true })
}
