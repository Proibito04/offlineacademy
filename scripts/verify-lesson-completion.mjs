import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

// Run against a disposable app/database seeded with a `completion-test` course
// containing the three VIDEO lesson IDs below and a browser-playable 30s video.
// Give at least one lesson a null or deliberately incorrect stored duration.
// COMPLETION_TEST_URL defaults to http://127.0.0.1:5003.
// PLAYWRIGHT_MODULE and CHROMIUM_EXECUTABLE can select local browser tooling.
// Optional COMPLETION_TEST_SCREENSHOT_DIRECTORY saves desktop/mobile end screens.
// Fixture setup: prisma db push against an empty DATABASE_URL; create a course
// slugged completion-test and three ordered VIDEO lessons with IDs below,
// filePath pointing inside COURSES_ROOT to a 30s MP4, and duration=null.
// The script resets only those lessons' progress and restores the player setting.
const baseURL = process.env.COMPLETION_TEST_URL || 'http://127.0.0.1:5003'
const fixtureSlug = 'completion-test'
const lessonIds = ['completion-lesson-1', 'completion-lesson-2', 'completion-lesson-3']
const playwright = await import(process.env.PLAYWRIGHT_MODULE || 'playwright').catch(error => {
  throw new Error('Playwright is required. Install it locally or set PLAYWRIGHT_MODULE to its module path.', { cause: error })
})
const browser = await playwright.chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
})
const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' })
context.setDefaultTimeout(15_000)
const page = await context.newPage()
const pageErrors = []
const completionRequests = []
page.on('pageerror', error => pageErrors.push(error.message))
page.on('request', request => {
  if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/progress') return
  const body = request.postDataJSON()
  if (body?.completed === true) completionRequests.push(body)
})
const finished = () => page.getByRole('region', { name: 'Lesson finished', exact: true })
const lessonURL = id => `/watch/${id}?course=${fixtureSlug}`
let originalPlayer
let fixtures

async function screenshot(name) {
  const directory = process.env.COMPLETION_TEST_SCREENSHOT_DIRECTORY
  if (!directory) return
  await mkdir(directory, { recursive: true })
  await page.screenshot({ path: join(directory, `${name}.png`), fullPage: true })
}

async function apiJSON(path, options) {
  const response = await context.request.fetch(path, options)
  assert.ok(response.ok(), `${options?.method || 'GET'} ${path}: ${response.status()} ${await response.text()}`)
  return response.json()
}

async function progress(id) {
  return (await apiJSON(`/api/progress?lessonId=${id}`)).progress
}

async function waitForProgress(id, predicate, message) {
  const deadline = Date.now() + 15_000
  do {
    const saved = await progress(id)
    if (predicate(saved)) return saved
    await new Promise(resolve => setTimeout(resolve, 50))
  } while (Date.now() < deadline)
  assert.fail(message)
}

async function setPlayer(value) {
  await apiJSON('/api/settings', { method: 'POST', data: { key: 'videoPlayer', value } })
}

async function resetProgress(id) {
  const { lesson, course } = fixtures.find(data => data.lesson.id === id)
  await apiJSON('/api/progress', {
    method: 'POST', data: { lessonId: id, courseId: course.id, moduleId: lesson.moduleId, position: 0, completed: false },
  })
}

async function openLesson(id) {
  await page.goto(lessonURL(id))
  await page.locator('video').waitFor()
  await page.waitForFunction(() => {
    const video = document.querySelector('video')
    return video && Number.isFinite(video.duration) && video.duration > 0 && video.readyState >= 2
  })
  await page.locator('video').evaluate(video => video.pause())
  const duration = await page.locator('video').evaluate(video => video.duration)
  assert.ok(Math.abs(duration - 30) < 0.5, `Expected 30s fixture; actual duration is ${duration}`)
  assert.equal(await finished().count(), 0, 'Opening a lesson should show its video')
  return duration
}

async function seekTo(fraction, play = false) {
  await page.locator('video').evaluate(async (video, { fraction, play }) => {
    video.pause()
    const target = video.duration * fraction
    if (Math.abs(video.currentTime - target) > 0.01) {
      await new Promise(resolve => {
        video.addEventListener('seeked', resolve, { once: true })
        video.currentTime = target
      })
    }
    // At 0.25x there is time to inspect completion before the final frame.
    video.playbackRate = play ? 0.25 : 1
    video.dispatchEvent(new Event('timeupdate'))
    if (play) await video.play()
  }, { fraction, play })
}

async function finishVideo() {
  await page.locator('video').evaluate(async video => {
    video.playbackRate = 1
    video.currentTime = Math.max(0, video.duration - 0.12)
    await video.play()
  })
  await finished().waitFor({ state: 'visible' })
  assert.equal(await page.locator('video').evaluate(video => video.ended), true, 'End screen follows the actual end of playback')
}

try {
  fixtures = await Promise.all(lessonIds.map(id => apiJSON(`/api/lesson/${id}?course=${fixtureSlug}`)))
  assert.ok(fixtures.every(data => data.course.slug === fixtureSlug && data.lesson.type === 'VIDEO'), 'Use only the disposable completion-test fixture')
  assert.deepEqual(fixtures[0].course.modules.flatMap(module => module.lessons.map(lesson => lesson.id)), lessonIds, 'Fixture must contain exactly three ordered lessons')
  assert.ok(fixtures.some(data => data.lesson.duration == null || Math.abs(data.lesson.duration - 30) > 1), 'Fixture must exercise a missing or incorrect stored duration')
  originalPlayer = (await apiJSON('/api/settings')).videoPlayer
  await setPlayer('custom')
  for (const id of lessonIds) await resetProgress(id)

  const duration = await openLesson(lessonIds[0])
  await seekTo(0.979)
  // A brief stable window catches early completion even if progress requests race.
  for (let index = 0; index < 4; index++) {
    assert.equal((await progress(lessonIds[0]))?.completed ?? false, false, '97.9% must remain unfinished')
    await page.waitForTimeout(50)
  }
  assert.equal(completionRequests.length, 0)

  await seekTo(0.981, true)
  await waitForProgress(lessonIds[0], saved => saved?.completed, '98% of the actual media duration must save completion')
  assert.equal(completionRequests.length, 1, 'Complete once when crossing the threshold')
  assert.ok(completionRequests[0].position >= duration * 0.98 && completionRequests[0].position < duration, 'Persist the actual media position instead of the stored lesson duration')
  assert.equal(new URL(page.url()).pathname, `/watch/${lessonIds[0]}`, 'Completing never navigates automatically')
  assert.equal(await finished().count(), 0, 'Let the remaining video play before showing the end screen')
  const continuing = await page.locator('video').evaluate(video => ({ paused: video.paused, time: video.currentTime }))
  assert.equal(continuing.paused, false, 'Completion must not interrupt playback')
  assert.ok(continuing.time >= duration * 0.98, 'Refreshing completion must not restart the video')

  await finishVideo()
  await screenshot('desktop')
  assert.equal(new URL(page.url()).pathname, `/watch/${lessonIds[0]}`, 'Ending never navigates automatically')
  assert.equal(await finished().getByRole('link', { name: 'Previous lesson', exact: true }).count(), 0, 'First lesson has no previous action')
  await finished().getByRole('link', { name: 'Go to next lesson', exact: true }).waitFor()
  await finished().getByRole('button', { name: 'Review lesson', exact: true }).focus()
  await page.keyboard.press('Space')
  await finished().waitFor({ state: 'hidden' })
  const replay = await page.locator('video').evaluate(video => ({ time: video.currentTime, paused: video.paused }))
  assert.ok(replay.time < 2, `Review should restart from zero, got ${replay.time}`)
  assert.equal(replay.paused, false, 'Space activates the focused Review button')
  assert.equal((await progress(lessonIds[0])).completed, true, 'Review keeps completion saved')

  await page.getByRole('button', { name: 'Fullscreen', exact: true }).click()
  await page.waitForFunction(() => document.fullscreenElement?.classList.contains('video-player-container'))
  await finishVideo()
  assert.equal(await finished().evaluate(screen => document.fullscreenElement?.contains(screen)), true, 'End screen remains visible inside custom fullscreen')
  assert.equal(completionRequests.filter(body => body.lessonId === lessonIds[0]).length, 1, 'Reviewing must not duplicate completion writes')
  await page.evaluate(() => document.exitFullscreen())
  await finished().getByRole('link', { name: 'Go to next lesson', exact: true }).click()
  await page.waitForURL(url => url.pathname === `/watch/${lessonIds[1]}`)

  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
  await finishVideo()
  assert.equal(await finished().getByRole('link', { name: 'Previous lesson', exact: true }).getAttribute('href'), lessonURL(lessonIds[0]))
  await finished().getByRole('link', { name: 'Go to next lesson', exact: true }).click()
  await page.waitForURL(url => url.pathname === `/watch/${lessonIds[2]}`)
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
  await finishVideo()
  assert.equal(await finished().getByRole('link', { name: 'Go to next lesson', exact: true }).count(), 0, 'Last lesson has no next action')
  assert.equal(await finished().getByRole('link', { name: 'Back to library', exact: true }).getAttribute('href'), '/')
  await finished().getByRole('link', { name: 'Previous lesson', exact: true }).click()
  await page.waitForURL(url => url.pathname === `/watch/${lessonIds[1]}`)

  // A failed completion must leave navigation/review available and permit retry.
  await page.goto('about:blank')
  await resetProgress(lessonIds[1])
  let failedAttempts = 0
  await page.route('**/api/progress', async route => {
    const request = route.request()
    if (request.method() === 'POST' && request.postDataJSON()?.lessonId === lessonIds[1] && request.postDataJSON()?.completed === true && failedAttempts < 2) {
      failedAttempts += 1
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Simulated save failure' }) })
    } else await route.continue()
  })
  await openLesson(lessonIds[1])
  const thresholdFailure = page.waitForResponse(response => response.url().endsWith('/api/progress') && response.status() === 503)
  await seekTo(0.981)
  await thresholdFailure
  await finishVideo()
  await finished().getByRole('alert').waitFor()
  assert.equal(failedAttempts, 2, 'The ended fallback retries a failed threshold save')
  assert.equal((await progress(lessonIds[1])).completed, false, 'A failed save must not report completion')
  await finished().getByRole('button', { name: 'Retry saving', exact: true }).click()
  await waitForProgress(lessonIds[1], saved => saved?.completed, 'Retry must persist lesson completion')
  await finished().getByRole('alert').waitFor({ state: 'hidden' })
  await page.unroute('**/api/progress')

  // Browser-native controls use the same completion and end-screen behavior.
  await page.goto('about:blank')
  await setPlayer('native')
  await resetProgress(lessonIds[2])
  await page.setViewportSize({ width: 390, height: 844 })
  await openLesson(lessonIds[2])
  assert.equal(await page.locator('video').evaluate(video => video.controls), true)
  await seekTo(0.981)
  await waitForProgress(lessonIds[2], saved => saved?.completed, 'Native player must complete at 98%')
  assert.equal(await finished().count(), 0)
  await finishVideo()
  await screenshot('mobile')
  await finished().getByRole('button', { name: 'Review lesson', exact: true }).click()
  await finished().waitFor({ state: 'hidden' })
  assert.ok(await page.locator('video').evaluate(video => video.currentTime < 2 && !video.paused), 'Native-player Review restarts playback')
  assert.equal((await progress(lessonIds[2])).completed, true)
  assert.deepEqual(pageErrors, [], 'No uncaught browser errors')
  console.log('Lesson completion verification passed: actual-duration 98% threshold, uninterrupted playback, explicit navigation, review/keyboard, fullscreen, first/last lessons, failed-save retry, mobile and native controls.')
} finally {
  await page.goto('about:blank').catch(() => {})
  if (originalPlayer) await setPlayer(originalPlayer).catch(error => console.error('Could not restore fixture player setting:', error))
  await browser.close()
}
