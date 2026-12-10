import { prisma } from '@/lib/prisma'

// Uploads and workers can run in separate containers. The database is the
// cancellation authority and the lease token fences results already in flight.
export function monitorExerciseImport(id: string, parent?: AbortSignal, leaseToken?: string) {
  const controller = new AbortController()
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal
  let stopped = false
  let timer: ReturnType<typeof setTimeout>
  async function check() {
    signal.throwIfAborted()
    const row = await prisma.exerciseImport.findUnique({ where: { id }, select: { status: true, leaseToken: true } })
    if (row?.status === 'cancelled' || (leaseToken && row?.leaseToken !== leaseToken)) {
      controller.abort(new Error('Worksheet import was cancelled or reassigned.'))
      signal.throwIfAborted()
    }
  }
  async function poll() {
    try { await check() }
    catch { /* Transient DB errors are retried; writes still require the current claim. */ }
    if (!stopped && !signal.aborted) timer = setTimeout(poll, 750)
  }
  timer = setTimeout(poll, 750)
  return { signal, check, stop() { stopped = true; clearTimeout(timer) } }
}
