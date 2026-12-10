'use client'

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { CalendarDays } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { buildActivityHeatmap, getActivityLevel, type ActivityDay, type LessonActivity } from '@/lib/activity-heatmap'
import { cn } from '@/lib/utils'

const activityColors = [
  'bg-muted',
  'bg-primary/20',
  'bg-primary/40',
  'bg-primary/70',
  'bg-primary',
]

const activityRanges = ['No lessons', '1 lesson', '2–3 lessons', '4–6 lessons', '7+ lessons']
const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const dateFormatter = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' })
const monthFormatter = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' })

function calendarDate(date: string) {
  return new Date(`${date}T00:00:00Z`)
}

function describeDay(day: ActivityDay) {
  return `${dateFormatter.format(calendarDate(day.date))}: ${day.count} ${day.count === 1 ? 'lesson' : 'lessons'} with saved activity${day.count > 0 ? ` · ${day.completed} currently completed` : ''}`
}

export function ActivityHeatmap({ activity, asOf }: { activity: LessonActivity[]; asOf: string }) {
  // Keep the initial server/client render identical, then use the viewer's calendar days.
  const [timeZone, setTimeZone] = useState('UTC')
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [hoveredDate, setHoveredDate] = useState<string | null>(null)
  const buttons = useRef(new Map<string, HTMLButtonElement>())

  useEffect(() => {
    setTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone)
  }, [])

  const days = useMemo(() => buildActivityHeatmap(activity, asOf, timeZone), [activity, asOf, timeZone])
  const firstDay = days[0]
  const lastDay = days[days.length - 1]
  const selectedDay = days.find(day => day.date === selectedDate) ?? lastDay
  const detailDay = days.find(day => day.date === hoveredDate) ?? selectedDay
  const activeDays = days.filter(day => day.count > 0).length
  const totalLessons = days.reduce((total, day) => total + day.count, 0)
  const offset = (calendarDate(firstDay.date).getUTCDay() + 6) % 7
  const weeks = Array.from({ length: Math.ceil((offset + days.length) / 7) }, (_, week) =>
    Array.from({ length: 7 }, (_, weekday) => days[week * 7 + weekday - offset] as ActivityDay | undefined)
  )
  const columns = { gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))` }

  function navigateDay(event: KeyboardEvent<HTMLButtonElement>, day: ActivityDay) {
    const index = days.indexOf(day)
    const nextIndex = {
      ArrowLeft: index - 7,
      ArrowRight: index + 7,
      ArrowUp: index - 1,
      ArrowDown: index + 1,
      Home: 0,
      End: days.length - 1,
    }[event.key]

    if (nextIndex === undefined) return
    event.preventDefault()
    setHoveredDate(null)
    const nextDay = days[Math.max(0, Math.min(days.length - 1, nextIndex))]
    buttons.current.get(nextDay.date)?.focus()
  }

  return (
    <Card className="mb-8" aria-labelledby="activity-heading">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle id="activity-heading" className="flex items-center gap-2">
            <CalendarDays className="h-5 w-5 text-primary" aria-hidden="true" />
            Learning activity
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            {dateFormatter.format(calendarDate(firstDay.date))} – {dateFormatter.format(calendarDate(lastDay.date))}
          </p>
        </div>
        <CardDescription id="activity-description">
          Latest saved activity per lesson over the past year.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          <span className="font-semibold text-foreground">{totalLessons} {totalLessons === 1 ? 'lesson' : 'lessons'}</span>
          {' with saved activity across '}
          <span className="font-semibold text-foreground">{activeDays} {activeDays === 1 ? 'day' : 'days'}</span>
        </p>

        <p id="activity-help" className="sr-only">
          Select a day for details. Use the arrow keys to explore dates, or Home and End to reach the first and last day.
        </p>
        <div className="overflow-x-auto pb-2 custom-scrollbar">
          <div className="min-w-[740px]" aria-describedby="activity-description activity-help">
            <div className="mb-2 ml-9 grid gap-1 text-xs text-muted-foreground" style={columns} aria-hidden="true">
              {weeks.map((week, index) => {
                const monthStart = week.find(day => day?.date.endsWith('-01'))
                return (
                  <span key={index} className="h-4 whitespace-nowrap">
                    {monthStart ? monthFormatter.format(calendarDate(monthStart.date)) : ''}
                  </span>
                )
              })}
            </div>
            <div className="flex gap-2">
              <div className="grid w-7 shrink-0 grid-rows-[repeat(7,minmax(0,1fr))] gap-1 text-[10px] text-muted-foreground" aria-hidden="true">
                {weekdays.map((weekday, index) => (
                  <span key={weekday} className="flex items-center">{index % 2 === 0 ? weekday : ''}</span>
                ))}
              </div>
              <div className="grid min-w-0 flex-1 gap-1" style={columns} onMouseLeave={() => setHoveredDate(null)}>
                {weeks.map((week, index) => (
                  <div key={index} className="grid grid-rows-[repeat(7,minmax(0,1fr))] gap-1">
                    {week.map((day, weekday) => day ? (
                      <button
                        key={day.date}
                        ref={button => {
                          if (button) buttons.current.set(day.date, button)
                          else buttons.current.delete(day.date)
                        }}
                        type="button"
                        className={cn(
                          'aspect-square w-full rounded-sm border border-foreground/5 transition-shadow hover:ring-2 hover:ring-foreground/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card',
                          activityColors[getActivityLevel(day.count)],
                          selectedDay.date === day.date && 'ring-1 ring-foreground/50'
                        )}
                        aria-label={describeDay(day)}
                        aria-pressed={selectedDay.date === day.date}
                        aria-describedby="activity-help"
                        title={describeDay(day)}
                        tabIndex={selectedDay.date === day.date ? 0 : -1}
                        onMouseEnter={() => setHoveredDate(day.date)}
                        onFocus={() => { setSelectedDate(day.date); setHoveredDate(null) }}
                        onClick={() => setSelectedDate(day.date)}
                        onKeyDown={event => navigateDay(event, day)}
                      />
                    ) : <span key={`empty-${weekday}`} className="aspect-square" aria-hidden="true" />)}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">{describeDay(detailDay)}</p>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground" role="group" aria-label="Activity intensity: no lessons, 1 lesson, 2 to 3 lessons, 4 to 6 lessons, 7 or more lessons">
            <span className="mr-1">Less</span>
            {activityColors.map((color, index) => (
              <span key={color} className={cn('h-3 w-3 rounded-sm border border-foreground/5', color)} title={activityRanges[index]} aria-hidden="true" />
            ))}
            <span className="ml-1">More</span>
          </div>
        </div>

        {totalLessons === 0 && (
          <p className="rounded-md bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
            No lesson activity recorded in the past year. Start a lesson to fill your calendar.
          </p>
        )}
        <p className="border-t pt-3 text-xs leading-relaxed text-muted-foreground">
          Each lesson appears on its latest saved date; earlier visits aren’t retained. Dates shown in {timeZone.replace(/_/g, ' ')}.
        </p>
      </CardContent>
    </Card>
  )
}
