import { prisma } from '@/lib/prisma'
import { processNextTranscription, transcriptionEnabled } from '@/lib/transcript-store'
import { cleanupEnhancedAudioFiles, processNextAudioEnhancement } from '@/lib/audio-enhancement-store'

// Reuse the durable worker for both tasks. Separate loops keep a long Whisper
// request from delaying audio work. Compose can run either loop independently.
const audioOnly = process.argv.includes('--audio-only')
const transcriptionOnly = process.argv.includes('--transcription-only')

const shutdown = new AbortController()
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => shutdown.abort(new Error('Worker stopped.')))

async function pause(ms: number) {
  if (shutdown.signal.aborted) return
  await new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); shutdown.signal.removeEventListener('abort', done); resolve() }
    const timer = setTimeout(done, ms)
    shutdown.signal.addEventListener('abort', done, { once: true })
  })
}

async function main() {
  console.log('Media worker starting; waiting for the web service to initialize its schema.')
  while (!shutdown.signal.aborted) {
    try {
      if (!audioOnly) await prisma.transcriptionJob.count()
      if (!transcriptionOnly) await prisma.audioEnhancementJob.count()
      break
    }
    catch { await pause(5000) }
  }
  async function transcriptionLoop() {
    while (!shutdown.signal.aborted) {
      try {
        if (!transcriptionEnabled() || !await processNextTranscription({ signal: shutdown.signal })) await pause(5000)
      } catch (error) { console.error('Transcription worker:', error); await pause(5000) }
    }
  }
  async function audioLoop() {
    let lastCleanup = 0
    while (!shutdown.signal.aborted) {
      try {
        if (Date.now() - lastCleanup > 60 * 60_000) { await cleanupEnhancedAudioFiles(); lastCleanup = Date.now() }
        if (!await processNextAudioEnhancement({ signal: shutdown.signal })) await pause(2000)
      } catch (error) { console.error('Audio enhancement worker:', error); await pause(5000) }
    }
  }
  await Promise.all([...(audioOnly ? [] : [transcriptionLoop()]), ...(transcriptionOnly ? [] : [audioLoop()])])
}

main().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => prisma.$disconnect())
