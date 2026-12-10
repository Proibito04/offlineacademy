'use client'

import { useRef, type ReactNode } from 'react'
import { Download, ExternalLink, FileText, Loader2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { COURSE_FILE_ACCEPT } from '@/lib/course-file-types'

export function MaterialFileRow({ title, size, url, preview, details, children }: {
  title: string
  size: number
  url: string
  preview: boolean
  details?: ReactNode
  children?: ReactNode
}) {
  const downloadUrl = `${url}?download=1`
  const sizeLabel = size < 1024 * 1024
    ? `${Math.max(1, Math.round(size / 1024))} KB`
    : `${(size / (1024 * 1024)).toFixed(1)} MB`

  return (
    <li className="flex flex-wrap items-center gap-2 rounded-md border p-3">
      <FileText className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <a
          href={preview ? url : downloadUrl}
          target={preview ? '_blank' : undefined}
          rel={preview ? 'noopener noreferrer' : undefined}
          download={preview ? undefined : true}
          className="block break-words text-sm font-medium hover:underline"
        >{title}</a>
        <p className="mt-0.5 text-xs text-muted-foreground">{sizeLabel}</p>
        {details}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {preview && (
          <Button asChild variant="ghost" size="icon" className="h-8 w-8">
            <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${title}`} title="Open file">
              <ExternalLink className="h-4 w-4" />
            </a>
          </Button>
        )}
        <Button asChild variant="ghost" size="icon" className="h-8 w-8">
          <a href={downloadUrl} download aria-label={`Download ${title}`} title="Download file"><Download className="h-4 w-4" /></a>
        </Button>
        {children}
      </div>
    </li>
  )
}

export function MaterialFileUpload({ uploading, disabled, onSelect }: {
  uploading: boolean
  disabled?: boolean
  onSelect: (file: File) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={COURSE_FILE_ACCEPT}
        hidden
        aria-label="Choose a file"
        disabled={disabled || uploading}
        onChange={event => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) onSelect(file)
        }}
      />
      <Button type="button" size="sm" onClick={() => input.current?.click()} disabled={disabled || uploading}>
        {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
        {uploading ? 'Uploading…' : 'Upload file'}
      </Button>
    </>
  )
}
