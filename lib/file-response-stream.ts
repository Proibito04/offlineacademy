import type { FileHandle } from 'node:fs/promises'

const BUFFER_SIZE = 256 * 1024

/** A bounded file stream that also handles cancellation during an in-flight read. */
export function fileResponseStream(file: FileHandle, start: number, end: number, signal: AbortSignal) {
  let position = start
  let finished = false
  let closing: Promise<void> | undefined
  let controller: ReadableStreamDefaultController<Uint8Array>

  const close = () => {
    finished = true
    signal.removeEventListener('abort', abort)
    closing ??= file.close()
    return closing
  }
  const abort = () => {
    if (finished) return
    // Mark the stream finished before a pending read can enqueue more bytes.
    const closed = close()
    controller.error(signal.reason ?? new DOMException('The request was aborted', 'AbortError'))
    void closed.catch(error => console.error('File close error:', error))
  }

  return new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    },
    async pull(streamController) {
      if (finished) return
      try {
        const buffer = Buffer.allocUnsafe(Math.min(BUFFER_SIZE, end - position + 1))
        const { bytesRead } = await file.read(buffer, 0, buffer.length, position)
        if (finished) return
        if (bytesRead === 0) throw new Error('File ended before the requested range was read')
        position += bytesRead
        streamController.enqueue(buffer.subarray(0, bytesRead))
        if (position > end) {
          streamController.close()
          await close()
        }
      } catch (error) {
        if (!finished) {
          streamController.error(error)
          await close()
        }
      }
    },
    cancel() { return close() },
  }, { highWaterMark: BUFFER_SIZE, size: chunk => chunk.byteLength })
}
