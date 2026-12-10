import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runMediaProcess } from '@/lib/media-process'
import { CourseLessonError } from '@/lib/course-lessons'

async function withPdf<T>(data: Buffer, work: (source: string, dir: string, signal: AbortSignal) => Promise<T>, signal?: AbortSignal) {
  const dir = await mkdtemp(join(tmpdir(), 'academy-worksheet-'))
  const source = join(dir, 'source.pdf')
  const timeout = AbortSignal.timeout(60_000)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    await writeFile(source, data, { mode: 0o600, signal: deadline })
    return await work(source, dir, deadline)
  } finally { await rm(dir, { recursive: true, force: true }) }
}

export async function inspectWorksheet(data: Buffer, signal?: AbortSignal) {
  if (!/^%PDF-\d\.\d/.test(data.subarray(0, 8).toString('ascii'))) throw new CourseLessonError('Choose a valid PDF worksheet.')
  const { stdout } = await withPdf(data, (source, _dir, deadline) => runMediaProcess('pdfinfo', [source], deadline), signal).catch(error => {
    signal?.throwIfAborted()
    if (error.code === 'ENOENT') throw new CourseLessonError('PDF tools are unavailable on the server.', 503)
    throw new CourseLessonError('This PDF could not be opened. Check the file or remove its password.')
  })
  const pages = Number(/^Pages:\s+(\d+)/m.exec(stdout)?.[1])
  if (!pages || /^Encrypted:\s+yes/m.test(stdout)) throw new CourseLessonError('Choose an unencrypted PDF with at least one page.')
  return pages
}

export function worksheetPages(data: Buffer, start: number, end: number, signal?: AbortSignal) {
  return withPdf(data, async (source, dir, deadline) => {
    await runMediaProcess('pdfseparate', ['-f', String(start), '-l', String(end), source, join(dir, 'page-%d.pdf')], deadline)
    const paths = Array.from({ length: end - start + 1 }, (_, index) => join(dir, 'page-' + (start + index) + '.pdf'))
    if (paths.length === 1) return readFile(paths[0])
    const batch = join(dir, 'batch.pdf')
    await runMediaProcess('pdfunite', [...paths, batch], deadline)
    return readFile(batch)
  }, signal)
}

export function worksheetPageImage(data: Buffer, page: number, signal?: AbortSignal) {
  return withPdf(data, async (source, dir, deadline) => {
    const prefix = join(dir, 'preview')
    await runMediaProcess('pdftoppm', ['-f', String(page), '-l', String(page), '-singlefile', '-scale-to', '1400', '-png', source, prefix], deadline)
    return readFile(prefix + '.png')
  }, signal)
}

/** Carry the table of contents and explicit answer keys across visual page batches. */
export function worksheetReferenceText(data: Buffer, signal?: AbortSignal) {
  return withPdf(data, async (source, dir, deadline) => {
    const path = join(dir, 'text')
    await runMediaProcess('pdftotext', ['-layout', source, path], deadline)
    // Extremely large text layers do not fit in a grading prompt; the page PDFs
    // are still available to the model, including worksheets that are scans.
    if ((await stat(path)).size > 8 * 1024 * 1024) return ''
    const pages = (await readFile(path, 'utf8')).split('\f')
    const keyHeading = /^\s*(answer key|answers\b|solutions?\b|corrig[ée]s?\b|réponses\b|soluzioni\b|risposte\b)/im
    const contentsHeading = /^\s*(outline|table of contents|contents|sommaire|indice|sommario)\s*$/im
    return pages.flatMap((page, i) => contentsHeading.test(page) || keyHeading.test(page)
      ? ['PDF page ' + (i + 1) + ':\n' + page.trim()] : []).join('\n').slice(0, 20000)
  }, signal)
}
