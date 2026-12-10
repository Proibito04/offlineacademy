import { setTimeout as pause } from 'node:timers/promises'
import { prisma } from '@/lib/prisma'
import { processNextExerciseImport } from '@/lib/exercise-import-jobs'

const shutdown = new AbortController()
for (const name of ['SIGTERM','SIGINT']) process.once(name, () => shutdown.abort())
async function run() {
  while (!shutdown.signal.aborted) {
    try {
      if (await processNextExerciseImport({ signal: shutdown.signal })) continue
    } catch (error) {
      if ((error as {code?: string}).code !== 'P2021') console.error('Exercise import worker:', error)
    }
    await pause(2500, undefined, { signal: shutdown.signal }).catch(() => {})
  }
}
run().finally(() => prisma.$disconnect())
