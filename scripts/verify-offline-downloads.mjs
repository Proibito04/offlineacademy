// Run against a disposable production-build instance with a playable video and
// a default caption track. Opening the online watch page can record progress.
// node scripts/verify-offline-downloads.mjs http://localhost:6969/watch/FIXTURE [SECOND_FIXTURE_URL]
import assert from 'node:assert/strict'
import { createServer, request as proxyRequest } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const watch = new URL(process.argv[2])
const second = process.argv[3] ? new URL(process.argv[3]) : null
assert.equal(watch.protocol, 'http:')
assert.match(watch.pathname, /^\/watch\/[^/]+$/)
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const profile = await mkdtemp(join(tmpdir(), 'academy-offline-browser-'))
let disconnected = false
let mediaTransfer = 'normal'
let holdDownload
const proxy = createServer((incoming, outgoing) => {
  if (disconnected) { incoming.socket.destroy(); return }
  if (mediaTransfer !== 'normal' && incoming.url.startsWith('/api/files/') && !incoming.headers.range &&
      !/\.(vtt|srt)(\?|$)/i.test(incoming.url)) {
    if (mediaTransfer === 'fail') { outgoing.writeHead(503).end(); return }
    holdDownload()
    return
  }
  const upstream = proxyRequest(new URL(incoming.url, watch), {
    method: incoming.method, headers: { ...incoming.headers, host: watch.host },
  }, response => {
    outgoing.writeHead(response.statusCode, response.headers)
    response.pipe(outgoing)
  })
  upstream.on('error', () => outgoing.destroy())
  outgoing.on('close', () => upstream.destroy())
  incoming.pipe(upstream)
})
let context
async function openBrowser() {
  context = await chromium.launchPersistentContext(profile, {
    headless: true, executablePath: process.env.CHROMIUM_PATH,
    args: ['--autoplay-policy=no-user-gesture-required'],
  })
  return context.pages()[0]
}

try {
  await new Promise((resolve, reject) => { proxy.once('error', reject); proxy.listen(0, '127.0.0.1', resolve) })
  const origin = 'http://127.0.0.1:' + proxy.address().port
  const watchUrl = origin + watch.pathname + watch.search
  let page = await openBrowser()
  await page.goto(watchUrl)
  const save = page.getByRole('button', { name: 'Save for offline' })
  await page.waitForFunction(() => navigator.serviceWorker.controller)
  await page.locator('video').evaluate(video => video.pause())
  mediaTransfer = 'hold'
  const held = new Promise(resolve => { holdDownload = resolve })
  await save.click()
  await Promise.race([held, new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error('Download did not start')), 15000)
    timer.unref()
  })])
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await save.waitFor()
  mediaTransfer = 'fail'
  await save.click()
  await page.getByText(/complete video could not be downloaded/).waitFor()
  await page.getByRole('link', { name: 'Downloads', exact: true }).click()
  await page.getByText('No downloaded videos').waitFor()

  mediaTransfer = 'normal'
  await page.goto(origin)
  await page.getByRole('link', { name: 'Downloads', exact: true }).first().waitFor({ state: 'attached' })
  if (second) {
    await page.goto(origin + second.pathname + second.search)
    await save.click()
    await page.getByText('Ready offline', { exact: true }).waitFor()
  }
  await page.goto(watchUrl)
  await save.click()
  await page.getByText('Ready offline', { exact: true }).waitFor()
  // Shut the browser down and make even service-worker network fetches fail.
  await context.close()
  disconnected = true
  page = await openBrowser()
  await context.setOffline(true)
  await page.goto(origin)
  await page.getByRole('heading', { name: 'Downloads' }).waitFor()
  await page.getByRole('link', { name: /^Play / }).first().waitFor()
  assert.equal(await page.getByRole('link', { name: /^Play / }).count(), second ? 2 : 1)
  await page.getByRole('link', { name: /^Play / }).first().click()
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
  const result = await page.locator('video').evaluate(async video => {
    video.currentTime = video.duration / 2
    if (video.seeking) await new Promise(resolve => video.addEventListener('seeked', resolve, { once: true }))
    await video.play()
    await new Promise(resolve => video.addEventListener('timeupdate', resolve, { once: true }))
    video.pause()
    return { src: video.currentSrc, fraction: video.currentTime / video.duration }
  })
  assert.match(result.src, /^blob:/)
  assert.ok(result.fraction >= 0.49)
  await page.waitForFunction(() => document.querySelector('video').textTracks[0]?.cues?.length > 0)
  await page.goto(watchUrl)
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
  page.once('dialog', dialog => dialog.dismiss())
  await page.getByRole('button', { name: /^Delete / }).first().click()
  assert.equal(await page.locator('video').count(), 1)
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: /^Delete / }).first().click()
  if (second) {
    await page.waitForFunction(() => document.querySelectorAll('ul[aria-label="Saved videos"] li').length === 1)
    await page.getByRole('link', { name: /^Play / }).click()
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
    page.once('dialog', dialog => dialog.accept())
    await page.getByRole('button', { name: /^Delete / }).click()
  }
  await page.getByText('No downloaded videos').waitFor()
  await page.reload()
  await page.getByText('No downloaded videos').waitFor()
  assert.equal(await page.locator('video').count(), 0)
  disconnected = false
  await context.setOffline(false)
  await page.goto(watchUrl)
  await page.getByRole('button', { name: 'Save for offline' }).click()
  await page.getByText('Ready offline', { exact: true }).waitFor()
  console.log('Passed cancellation, failed transfer, retry, cold offline launch, list, play, seek, captions, direct lesson link, delete and re-download.')
} finally {
  await context?.close()
  proxy.closeAllConnections()
  await new Promise(resolve => proxy.close(resolve))
  await rm(profile, { recursive: true, force: true })
}
