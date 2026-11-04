'use client'

import { Download, FileText } from 'lucide-react'
import { courseFileUrl } from '@/lib/course-file-url'

export interface LessonMaterial {
  id: string
  title: string
  filePath: string
  mimeType: string
}

export function LessonMaterials({ contentPath, resources }: {
  contentPath?: string | null
  resources?: LessonMaterial[]
}) {
  if (!contentPath && !resources?.length) return null
  return (
    <section className="border-t bg-card p-4 lg:p-6 space-y-4" aria-label="Lesson materials">
      {contentPath && (
        <details>
          <summary className="cursor-pointer font-medium">Lesson notes</summary>
          <iframe
            src={courseFileUrl(contentPath)}
            title="Lesson notes"
            loading="lazy"
            sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads"
            className="mt-3 w-full h-[60vh] rounded-lg border bg-white"
          />
        </details>
      )}
      {!!resources?.length && (
        <div>
          <h2 className="font-medium mb-3">Resources <span className="text-muted-foreground">({resources.length})</span></h2>
          <ul className="grid gap-3">
            {resources.map(resource => (
              <li key={resource.id} className="rounded-lg border p-3 space-y-2">
                <div className="flex items-start gap-3">
                  <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                  <a href={courseFileUrl(resource.filePath)} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 break-words text-sm hover:underline">
                    {resource.title}
                  </a>
                  <a href={courseFileUrl(resource.filePath) + '?download=1'} download aria-label={`Download ${resource.title}`} className="shrink-0 p-1 text-muted-foreground hover:text-foreground">
                    <Download className="h-4 w-4" />
                  </a>
                </div>
                {resource.mimeType.startsWith('audio/') && (
                  <audio controls preload="none" src={courseFileUrl(resource.filePath)} className="w-full" aria-label={resource.title} />
                )}
                {resource.mimeType.startsWith('video/') && (
                  <video controls preload="none" src={courseFileUrl(resource.filePath)} className="w-full max-h-80 rounded bg-black" aria-label={resource.title} />
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
