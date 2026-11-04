import assert from 'node:assert/strict'
import { getCourseEntryLesson } from '@/lib/course-entry'

const lesson = (id: string, completed?: boolean, lastWatched: Date | string | null = null) => ({
  id,
  progress: completed === undefined ? null : { completed, lastWatched },
})

assert.equal(getCourseEntryLesson([]), null, 'An empty course has no entry lesson')
assert.equal(getCourseEntryLesson([lesson('first'), lesson('second')])?.id, 'first')
assert.equal(getCourseEntryLesson([
  lesson('first', true), lesson('second'), lesson('third'),
])?.id, 'second', 'Continue at the first unfinished lesson')
assert.equal(getCourseEntryLesson([
  lesson('first'),
  lesson('second', false, '2026-11-03T08:00:00Z'),
  lesson('third', true, '2026-11-04T08:00:00Z'),
])?.id, 'second', 'A newer completion must not displace an unfinished lesson')
assert.equal(getCourseEntryLesson([
  lesson('first', false, '2026-11-02T08:00:00Z'),
  lesson('second', false, new Date('2026-11-03T08:00:00Z')),
])?.id, 'second', 'Resume the most recent unfinished lesson')
assert.equal(getCourseEntryLesson([
  lesson('first', true), lesson('second', true),
])?.id, 'first', 'Completed courses start from the beginning for review')

console.log('Course entry selection verification passed')
