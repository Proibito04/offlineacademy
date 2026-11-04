'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Bell, CheckCheck, Play } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { getCourseDisplayName } from '@/lib/course-display'

interface Notification {
  id: string
  createdAt: string
  readAt: string | null
  lesson: {
    id: string
    title: string
    module: { name: string; course: { name: string; displayName: string | null; slug: string } }
  }
}

export function LessonNotifications() {
  const router = useRouter()
  const [notifications, setNotifications] = useState<Notification[]>([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [asOf, setAsOf] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const newest = useRef<string | null | undefined>(undefined)
  const inFlight = useRef(false)
  const menuOpen = useRef(false)

  const refresh = useCallback(async (before?: string) => {
    if (inFlight.current) return
    inFlight.current = true
    try {
      const response = await fetch(`/api/notifications${before ? `?before=${encodeURIComponent(before)}` : ''}`, { cache: 'no-store' })
      if (!response.ok) throw new Error('Could not load notifications. Try again.')
      const data = await response.json()
      if (!before) {
        const latest = data.notifications[0]?.id ?? null
        if (newest.current !== undefined && latest !== newest.current) {
          window.dispatchEvent(new Event('courses-updated'))
          router.refresh()
        }
        newest.current = latest
      }
      setNotifications(previous => before ? [...previous, ...data.notifications] : data.notifications)
      setUnreadCount(data.unreadCount)
      setHasMore(data.hasMore)
      setAsOf(data.asOf)
      setError('')
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not load notifications.')
    } finally {
      inFlight.current = false
      setLoaded(true)
    }
  }, [router])

  useEffect(() => {
    const update = () => { if (document.visibilityState === 'visible' && !menuOpen.current) void refresh() }
    void refresh()
    const interval = window.setInterval(update, 30_000)
    window.addEventListener('focus', update)
    document.addEventListener('visibilitychange', update)
    window.addEventListener('courses-scanned', update)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('focus', update)
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('courses-scanned', update)
    }
  }, [refresh])

  const markRead = async (ids?: string[]) => {
    setBusy(true)
    try {
      const response = await fetch('/api/notifications', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ids ? { ids } : { through: asOf }),
      })
      if (!response.ok) throw new Error('Could not mark notifications as read. Try again.')
      await refresh()
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not update notifications.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <DropdownMenu onOpenChange={open => { menuOpen.current = open; if (open) void refresh() }}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="header-control relative shrink-0" aria-label={`New lessons${unreadCount ? `, ${unreadCount} unread` : ''}`}>
          <Bell className="h-5 w-5" />
          {unreadCount > 0 && (
            <span aria-hidden="true" className="absolute -right-1 -top-1 min-w-5 rounded-full bg-primary px-1 text-[10px] font-bold leading-5 text-primary-foreground">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={12} className="w-[calc(100vw-2rem)] max-w-sm p-2">
        <div className="flex items-center justify-between gap-2">
          <DropdownMenuLabel>New lessons {unreadCount > 0 && `(${unreadCount})`}</DropdownMenuLabel>
          {unreadCount > 0 && (
            <Button variant="ghost" size="sm" disabled={busy || !asOf} onClick={() => void markRead()} className="gap-1 text-xs">
              <CheckCheck className="h-4 w-4" /> Mark all read
            </Button>
          )}
        </div>
        <DropdownMenuSeparator />
        <div className="max-h-[min(65vh,28rem)] overflow-y-auto">
          {!loaded && <p className="p-5 text-sm text-muted-foreground">Loading new lessons…</p>}
          {error && <div role="alert" className="p-3 text-sm text-destructive">{error} <button className="underline" onClick={() => void refresh()}>Retry</button></div>}
          {loaded && !error && notifications.length === 0 && (
            <p className="p-5 text-sm text-muted-foreground">You’re up to date. Newly imported lessons will appear here.</p>
          )}
          {notifications.map(notification => (
            <DropdownMenuItem key={notification.id} asChild className="mb-1 items-start gap-3 p-3">
              <Link href={`/watch/${notification.lesson.id}?course=${encodeURIComponent(notification.lesson.module.course.slug)}`} onClick={() => { if (!notification.readAt) void markRead([notification.id]) }}>
                <span className={`mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${notification.readAt ? 'bg-muted text-muted-foreground' : 'bg-primary/15 text-primary'}`}><Play className="h-4 w-4" /></span>
                <span className="min-w-0 flex-1">
                  <span className={`block text-sm ${notification.readAt ? '' : 'font-semibold'}`}>{notification.lesson.title}</span>
                  <span className="mt-1 block text-xs text-muted-foreground">{getCourseDisplayName(notification.lesson.module.course)} · {notification.lesson.module.name}</span>
                  <time dateTime={notification.createdAt} className="mt-1 block text-xs text-muted-foreground">Added {new Date(notification.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
                </span>
                {!notification.readAt && <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="Unread" />}
              </Link>
            </DropdownMenuItem>
          ))}
          {hasMore && <Button variant="ghost" className="w-full" onClick={() => void refresh(notifications[notifications.length - 1]?.id)}>Load older lessons</Button>}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
