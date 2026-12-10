'use client'

import * as React from 'react'
import Link from 'next/link'
import { ArrowLeft, BarChart2, Download, Menu, Plus, RefreshCw, Search, Settings, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ThemeToggle } from '@/components/ThemeToggle'
import { LessonNotifications } from '@/components/LessonNotifications'
import { cn } from '@/lib/utils'

interface HeaderProps {
  showSearchFilter?: boolean
  showScanButtons?: boolean
  showBackButton?: boolean
  backHref?: string
  backLabel?: string
  onSearchClick?: () => void
  onFilterClick?: () => void
  onQuickScan?: () => void
  onFullScan?: () => void
  scanDisabled?: boolean
}

export function Header({
  showSearchFilter = true,
  showScanButtons = false,
  showBackButton = false,
  backHref,
  backLabel,
  onSearchClick,
  onQuickScan,
  onFullScan,
  scanDisabled = false,
}: HeaderProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false)

  return (
    <header className="sticky top-0 z-40 w-full border-b bg-background">
      <div className="container mx-auto flex flex-wrap items-center gap-2 px-4 py-3 sm:gap-4">
        <div className="flex min-w-0 flex-1 items-center gap-2 md:flex-none">
          {showBackButton && backHref && (
            <Button asChild variant="ghost" size="sm" className="shrink-0">
              <Link href={backHref} aria-label={backLabel || 'Back'}>
                <ArrowLeft className="h-4 w-4" />
                <span className="hidden sm:inline">{backLabel || 'Back'}</span>
              </Link>
            </Button>
          )}
          <Link href="/" className="truncate rounded-sm text-base font-semibold tracking-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label="OfflineAcademy Home">
            OfflineAcademy
          </Link>
        </div>

        <nav
          id="main-navigation"
          aria-label="Main navigation"
          className={cn(
            'order-last w-full flex-col gap-1 border-t pt-3 md:order-none md:ml-auto md:flex md:w-auto md:flex-row md:border-0 md:pt-0',
            mobileMenuOpen ? 'flex' : 'hidden'
          )}
        >
          {showSearchFilter && onSearchClick && (
            <Button variant="ghost" size="sm" className="justify-start" onClick={() => { onSearchClick(); setMobileMenuOpen(false) }}>
              <Search className="h-4 w-4" />Search
            </Button>
          )}
          {showScanButtons && (
            <>
              {onQuickScan && (
                <Button size="sm" className="justify-start" onClick={() => { onQuickScan(); setMobileMenuOpen(false) }} disabled={scanDisabled}>
                  <RefreshCw className="h-4 w-4" />Quick Scan
                </Button>
              )}
              {onFullScan ? (
                <Button variant="ghost" size="sm" className="justify-start" onClick={() => { onFullScan(); setMobileMenuOpen(false) }} disabled={scanDisabled}>
                  <Plus className="h-4 w-4" />Full Scan
                </Button>
              ) : (
                <Button asChild variant="ghost" size="sm" className="justify-start">
                  <Link href="/scan" onClick={() => setMobileMenuOpen(false)}><Plus className="h-4 w-4" />Full Scan</Link>
                </Button>
              )}
            </>
          )}
          <Button asChild variant="ghost" size="sm" className="justify-start">
            <a href="/downloads"><Download className="h-4 w-4" />Downloads</a>
          </Button>
          <Button asChild variant="ghost" size="sm" className="justify-start">
            <Link href="/analytics" onClick={() => setMobileMenuOpen(false)}><BarChart2 className="h-4 w-4" />Analytics</Link>
          </Button>
          <Button asChild variant="ghost" size="sm" className="justify-start">
            <Link href="/settings" onClick={() => setMobileMenuOpen(false)}><Settings className="h-4 w-4" />Settings</Link>
          </Button>
        </nav>

        <div className="flex shrink-0 items-center gap-1">
          <ThemeToggle />
          <LessonNotifications />
          <Button
            variant="ghost"
            size="icon"
            className="md:hidden"
            onClick={() => setMobileMenuOpen(open => !open)}
            aria-label="Menu"
            aria-expanded={mobileMenuOpen}
            aria-controls="main-navigation"
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </Button>
        </div>
      </div>
    </header>
  )
}
