import { spawn } from 'node:child_process'

export class MediaProcessError extends Error {
  constructor(message: string, readonly code?: string) { super(message) }
}

/** No shell, bounded diagnostics, and no cleanup until an aborted child exits. */
export async function runMediaProcess(command: string, args: string[], signal?: AbortSignal): Promise<{ stdout: string; stderr: string }> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    let failure: Error | undefined
    let killTimer: ReturnType<typeof setTimeout> | undefined
    let aborting = false
    const abort = () => {
      if (aborting) return
      aborting = true
      child.kill('SIGTERM')
      killTimer = setTimeout(() => child.kill('SIGKILL'), 5000)
    }
    child.stdout.on('data', chunk => { stdout = (stdout + chunk.toString()).slice(-64_000) })
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-64_000) })
    child.once('error', error => { failure = new MediaProcessError(error.message, (error as NodeJS.ErrnoException).code) })
    child.once('close', code => {
      clearTimeout(killTimer)
      signal?.removeEventListener('abort', abort)
      if (signal?.aborted) reject(signal.reason || new Error('Media process stopped.'))
      else if (failure) reject(failure)
      else if (code !== 0) reject(new MediaProcessError(`${command} failed (${code}): ${stderr.slice(-1500)}`))
      else resolve({ stdout, stderr })
    })
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
  })
}
