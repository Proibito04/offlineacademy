'use client'

import * as React from 'react'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'

interface ShortcutItem {
  key: string
  description: string
}

const shortcuts: ShortcutItem[] = [
  { key: 'Tap Space / K', description: 'Play / Pause' },
  { key: 'Hold Space', description: 'Play at 2× until released' },
  { key: 'J / ←', description: 'Rewind 10s' },
  { key: '→', description: 'Forward 5s' },
  { key: 'L', description: 'Forward 30s' },
  { key: '↑ / ↓', description: 'Volume Up / Down' },
  { key: 'M', description: 'Mute / Unmute' },
  { key: 'F', description: 'Toggle Fullscreen' },
  { key: ', / [', description: 'Decrease speed' },
  { key: '. / ]', description: 'Increase speed' },
  { key: '0-9', description: 'Seek to 0%-90%' },
  { key: 'P / I', description: 'Toggle Picture-in-Picture' },
  { key: 'Esc', description: 'Close overlay / exit fullscreen / exit PiP' },
  { key: '?', description: 'Show / Hide This Overlay' },
]

export function KeyboardShortcutsOverlay({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  return (
    <Dialog open={isOpen} onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="max-w-md" closeLabel="Close shortcuts">
        <DialogTitle>Keyboard shortcuts</DialogTitle>
        <DialogDescription>Playback controls. Press ? to toggle this list.</DialogDescription>
        <div className="mt-5 space-y-2">
          {shortcuts.map(item => (
            <div key={item.key} className="flex items-center gap-3 text-sm">
              <kbd className="min-w-[110px] shrink-0 rounded border bg-muted px-2 py-1 font-mono text-xs text-muted-foreground">
                {item.key}
              </kbd>
              <span>{item.description}</span>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
