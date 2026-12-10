import assert from 'node:assert/strict'
import { buildActivityHeatmap, getActivityLevel } from '../lib/activity-heatmap'

const empty = buildActivityHeatmap([], '2026-11-10T12:00:00Z')
assert.equal(empty.length, 365)
assert.equal(empty[0].date, '2025-11-11')
assert.equal(empty.at(-1)?.date, '2026-11-10')
assert.ok(empty.every(day => day.count === 0 && day.completed === 0))
assert.equal(new Set(empty.map(day => day.date)).size, 365, 'Each calendar day appears once')

assert.deepEqual(
  [0, 1, 2, 3, 4, 6, 7, 50].map(getActivityLevel),
  [0, 1, 2, 2, 3, 3, 4, 4],
  'Color levels use consistent lesson-count thresholds',
)

const midnight = buildActivityHeatmap([
  { lastWatched: '2026-11-09T22:59:59Z', completed: true },
  { lastWatched: '2026-11-09T23:00:00Z', completed: false },
  { lastWatched: '2026-11-10T10:00:00Z', completed: true },
  { lastWatched: '2026-11-10T12:00:01Z', completed: true },
  { lastWatched: '2026-11-11T12:00:00Z', completed: true },
  { lastWatched: '2025-11-10T12:00:00Z', completed: true },
  { lastWatched: 'invalid date', completed: true },
], '2026-11-10T12:00:00Z', 'Europe/Rome')
assert.deepEqual(midnight.at(-2), { date: '2026-11-09', count: 1, completed: 1 })
assert.deepEqual(midnight.at(-1), { date: '2026-11-10', count: 2, completed: 1 })
assert.equal(midnight.reduce((count, day) => count + day.count, 0), 3, 'Ignore invalid, future and old timestamps')

const romeToday = buildActivityHeatmap([], '2026-11-09T23:30:00Z', 'Europe/Rome')
assert.equal(romeToday.at(-1)?.date, '2026-11-10', 'The final date follows the requested timezone')

const leapYear = buildActivityHeatmap([
  { lastWatched: '2024-02-29T10:00:00Z', completed: true },
], '2024-03-01T12:00:00Z')
assert.deepEqual(leapYear.slice(-3).map(day => day.date), ['2024-02-28', '2024-02-29', '2024-03-01'])
assert.deepEqual(leapYear.at(-2), { date: '2024-02-29', count: 1, completed: 1 })

const newYear = buildActivityHeatmap([
  { lastWatched: '2025-12-31T22:30:00Z', completed: false },
  { lastWatched: '2025-12-31T23:30:00Z', completed: true },
], '2026-01-01T12:00:00Z', 'Europe/Rome')
assert.deepEqual(newYear.slice(-2), [
  { date: '2025-12-31', count: 1, completed: 0 },
  { date: '2026-01-01', count: 1, completed: 1 },
])

const daylightSaving = buildActivityHeatmap([
  { lastWatched: '2026-03-28T23:30:00Z', completed: false },
  { lastWatched: '2026-03-29T01:30:00Z', completed: true },
  { lastWatched: '2026-10-25T00:30:00Z', completed: false },
  { lastWatched: '2026-10-25T01:30:00Z', completed: true },
], '2026-11-10T12:00:00Z', 'Europe/Rome')
assert.deepEqual(daylightSaving.find(day => day.date === '2026-03-29'), { date: '2026-03-29', count: 2, completed: 1 })
assert.deepEqual(daylightSaving.find(day => day.date === '2026-10-25'), { date: '2026-10-25', count: 2, completed: 1 })
assert.equal(new Set(daylightSaving.map(day => day.date)).size, 365, 'DST preserves a continuous calendar')

assert.throws(() => buildActivityHeatmap([], 'invalid date'), RangeError)

console.log('Activity heatmap verification passed: empty days, levels, local midnight, date boundaries, DST and invalid/out-of-range activity.')
