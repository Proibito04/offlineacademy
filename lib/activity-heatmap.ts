export interface LessonActivity {
  lastWatched: string
  completed: boolean
}

export interface ActivityDay {
  date: string
  count: number
  completed: number
}

const DAY_MS = 24 * 60 * 60 * 1000

function dateKey(formatter: Intl.DateTimeFormat, date: Date): string {
  const parts = formatter.formatToParts(date)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(value => value.type === type)!.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

export function buildActivityHeatmap(
  activity: LessonActivity[],
  asOf: string,
  timeZone = 'UTC',
): ActivityDay[] {
  const end = new Date(asOf)
  if (!Number.isFinite(end.getTime())) throw new RangeError('Invalid activity heatmap date')

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  // Iterate date-only UTC values so each local calendar day gets one cell,
  // even when daylight saving changes the length of that day.
  const lastDay = Date.parse(`${dateKey(formatter, end)}T00:00:00.000Z`)
  const firstDay = lastDay - 364 * DAY_MS
  const days: ActivityDay[] = Array.from({ length: 365 }, (_, index) => ({
    date: new Date(firstDay + index * DAY_MS).toISOString().slice(0, 10),
    count: 0,
    completed: 0,
  }))
  const daysByDate = new Map(days.map(day => [day.date, day]))

  for (const item of activity) {
    const timestamp = new Date(item.lastWatched)
    if (!Number.isFinite(timestamp.getTime()) || timestamp > end) continue
    const day = daysByDate.get(dateKey(formatter, timestamp))
    if (!day) continue
    day.count += 1
    if (item.completed) day.completed += 1
  }

  return days
}

export function getActivityLevel(count: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0
  if (count < 2) return 1
  if (count < 4) return 2
  if (count < 7) return 3
  return 4
}
