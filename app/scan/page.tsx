'use client'

import * as React from 'react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Loader2, CheckCircle, AlertCircle, RefreshCw, Database, FolderOpen, Play } from 'lucide-react'
import { Header } from '@/components/Header'

export default function ScanPage() {
  const [scanMode, setScanMode] = useState<'quick' | 'full' | null>(null)
  const scanning = scanMode !== null
  const [coursesRoot, setCoursesRoot] = useState('')
  const [directoryError, setDirectoryError] = useState('')
  const [result, setResult] = useState<{
    coursesCreated: number
    coursesUpdated: number
    coursesDeleted: number
    modulesCreated: number
    modulesUpdated: number
    lessonsCreated: number
    lessonsUpdated: number
    videosScanned?: number
    videosUpdated?: number
    errors: string[]
    duration: number
  } | null>(null)
  const [logs, setLogs] = useState<string[]>([])

  const addLog = (message: string) => {
    setLogs(prev => [...prev, `[${new Date().toLocaleTimeString()}] ${message}`])
  }

  React.useEffect(() => {
    fetch('/api/settings', { cache: 'no-store' })
      .then(async response => {
        const data = await response.json().catch(() => null)
        if (!response.ok || typeof data?.coursesRoot !== 'string' || !data.coursesRoot.trim()) {
          throw new Error(data?.error || 'Could not load the course directory. Reload the page to try again.')
        }
        setCoursesRoot(data.coursesRoot)
      })
      .catch(error => setDirectoryError(error instanceof Error ? error.message : 'Could not load the course directory.'))
  }, [])

  const handleScan = async (fullScan = false) => {
    if (scanning || !coursesRoot) return
    const mode = fullScan ? 'Full' : 'Quick'
    setScanMode(fullScan ? 'full' : 'quick')
    setResult(null)
    setLogs([])
    addLog(`Starting ${mode.toLowerCase()} scan of ${coursesRoot}...`)

    try {
      const response = await fetch('/api/scan', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullScan }),
      })
      const data = await response.json().catch(() => null)

      if (!response.ok || data?.success === false) {
        throw new Error(data?.error || `Scan failed (HTTP ${response.status}). Check that the server is running, then try again.`)
      }
      if (!data || !Array.isArray(data.errors) || typeof data.duration !== 'number') {
        throw new Error(`Scan returned an empty or invalid response (HTTP ${response.status}). Reload the page and try again.`)
      }

      setResult(data)
      window.dispatchEvent(new Event('courses-scanned'))
      addLog(`${mode} scan completed in ${data.duration}ms`)
      addLog(
        `Courses: ${data.coursesCreated} created, ${data.coursesUpdated} updated, ${data.coursesDeleted} deleted`
      )
      addLog(`Modules: ${data.modulesCreated} created, ${data.modulesUpdated} updated`)
      addLog(`Lessons: ${data.lessonsCreated} created, ${data.lessonsUpdated} updated`)
      if (typeof data.videosScanned === 'number' && typeof data.videosUpdated === 'number') {
        addLog(`Video durations: ${data.videosScanned} checked, ${data.videosUpdated} updated`)
      }

      if (data.errors.length > 0) {
        data.errors.forEach((err: string) => addLog(`ERROR: ${err}`))
      }
    } catch (error) {
      addLog(`ERROR: ${error instanceof Error ? error.message : 'Unknown error'}`)
    } finally {
      setScanMode(null)
    }
  }

  return (
    <div className="min-h-screen bg-background">
      <Header
        showScanButtons={true}
        onQuickScan={() => handleScan()}
        onFullScan={() => handleScan(true)}
        scanDisabled={scanning || !coursesRoot}
      />
      <main className="container mx-auto px-4 py-8 max-w-3xl">
        <div className="mb-8">
          <h1 className="text-2xl font-semibold tracking-tight mb-2">Scan Courses</h1>
          <p className="text-muted-foreground max-w-2xl">
            Scans your <code className="bg-muted px-1.5 py-0.5 rounded">{coursesRoot || 'configured course directory'}</code> for new content.
            Courses are detected from the folder tree below.
          </p>
          {directoryError && (
            <p role="alert" className="text-sm text-destructive mt-2">{directoryError}</p>
          )}
        </div>

        <Card className="mb-6">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FolderOpen className="h-5 w-5" />
              Start Scan
            </CardTitle>
            <CardDescription>
              Recursively scans for courses, modules, and lessons. Updates existing records, adds new ones, and keeps renamed display titles.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid gap-3 sm:grid-cols-2">
              <Button
                onClick={() => handleScan()}
                disabled={scanning || !coursesRoot}
                variant="outline"
                className="w-full gap-2"
                size="lg"
              >
                {scanMode === 'quick' ? <Loader2 className="h-5 w-5 animate-spin" /> : <RefreshCw className="h-5 w-5" />}
                {scanMode === 'quick' ? 'Quick scanning...' : 'Quick Scan'}
              </Button>
              <Button
                onClick={() => handleScan(true)}
                disabled={scanning || !coursesRoot}
                className="w-full gap-2"
                size="lg"
              >
                {scanMode === 'full' ? <Loader2 className="h-5 w-5 animate-spin" /> : <Database className="h-5 w-5" />}
                {scanMode === 'full' ? 'Full scanning...' : 'Full Scan'}
              </Button>
            </div>
            <div className="text-xs text-muted-foreground mt-3 space-y-1">
              <p>Quick Scan finds course content and fills in missing video durations.</p>
              <p>Full Scan also rechecks the duration of every video, including uploads. This can take longer.</p>
            </div>
          </CardContent>
        </Card>

        {result && (
          <Card className="mb-6">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                {result.errors.length > 0 ? (
                  <AlertCircle className="h-5 w-5 text-destructive" />
                ) : (
                  <CheckCircle className="h-5 w-5 text-green-500" />
                )}
                Scan Results
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-3 gap-4 text-center">
                <div className="p-4 bg-muted rounded-lg">
                  <p className="text-3xl font-bold text-primary">{result.coursesCreated + result.coursesUpdated}</p>
                  <p className="text-sm text-muted-foreground">Courses</p>
                </div>
                <div className="p-4 bg-muted rounded-lg">
                  <p className="text-3xl font-bold text-primary">{result.modulesCreated + result.modulesUpdated}</p>
                  <p className="text-sm text-muted-foreground">Modules</p>
                </div>
                <div className="p-4 bg-muted rounded-lg">
                  <p className="text-3xl font-bold text-primary">{result.lessonsCreated + result.lessonsUpdated}</p>
                  <p className="text-sm text-muted-foreground">Lessons</p>
                </div>
              </div>
              {typeof result.videosScanned === 'number' && typeof result.videosUpdated === 'number' && (
                <p className="text-sm text-muted-foreground">
                  Video durations: {result.videosScanned} checked, {result.videosUpdated} updated
                </p>
              )}
              <div className="text-sm text-muted-foreground">
                Completed in {result.duration}ms
              </div>
            </CardContent>
          </Card>
        )}

        {logs.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Play className="h-5 w-5" />
                Scan Logs
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="bg-muted p-4 rounded font-mono text-sm max-h-64 overflow-y-auto">
                {logs.map((log, i) => (
                  <div key={i} className="text-muted-foreground mb-1">{log}</div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}

        <Card className="mt-6 border-dashed">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FolderOpen className="h-5 w-5" />
              Expected Folder Structure
            </CardTitle>
          </CardHeader>
          <CardContent>
            <pre className="bg-muted p-4 rounded text-sm overflow-x-auto text-left leading-6 whitespace-pre">
{coursesRoot || 'Configured course directory'}/
├── Course Name 1/
│   ├── 01 - Introduction/
│   │   ├── 01 - Introduction.mp4
│   │   ├── 01 - Introduction.en.vtt
│   │   ├── 01 - Introduction.es.vtt
│   │   ├── 02 - Overview.pdf
│   │   └── 03 - Notes.txt
│   ├── 02 - Advanced/
│   │   ├── 01 - Deep Dive.mp4
│   │   └── 01 - Deep Dive.vtt
│   └── cover.jpg   ← optional thumbnail
├── Course Name 2/
│   ├── Module A/
│   │   ├── lesson1.mp4
│   │   ├── lesson1.srt
│   │   └── notes.md
│   └── Module B/
│       └── lesson1.json
└── Course Name 3/
    └── Module 1/
        ├── video1.mp4
        ├── diagram.pdf
        └── README.txt
            </pre>
            <div className="mt-3 space-y-2 text-sm text-muted-foreground">
              <p><strong>How the scanner reads it:</strong> course folder → module folder → lesson files.</p>
              <p><strong>Matching rule:</strong> subtitle files can either share the exact video base name, like <code className="bg-background px-1.5 py-0.5 rounded">lesson.mp4</code> + <code className="bg-background px-1.5 py-0.5 rounded">lesson.vtt</code>, or use language suffixes for multiple tracks, like <code className="bg-background px-1.5 py-0.5 rounded">lesson.en.vtt</code> + <code className="bg-background px-1.5 py-0.5 rounded">lesson.es.vtt</code>.</p>
              <p><strong>Subtitle formats:</strong> <code className="bg-background px-1.5 py-0.5 rounded">.vtt</code> is preferred for browser playback; <code className="bg-background px-1.5 py-0.5 rounded">.srt</code> files are detected and listed as best-effort tracks.</p>
              <p><strong>Sorting:</strong> numeric prefixes like <code className="bg-background px-1.5 py-0.5 rounded">01</code>, <code className="bg-background px-1.5 py-0.5 rounded">02</code>, <code className="bg-background px-1.5 py-0.5 rounded">10</code> keep lessons in learning order.</p>
            </div>
          </CardContent>
        </Card>
      </main>
    </div>
  )
}
