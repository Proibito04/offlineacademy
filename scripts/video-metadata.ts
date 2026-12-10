import { prisma } from '@/lib/prisma'
import { scanVideoMetadata } from '@/lib/video-metadata'

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: bun scripts/video-metadata.ts [--missing]')
    console.log('Refresh durations for every saved video; --missing only repairs missing or invalid durations.')
    console.log('Uses DATABASE_URL and the configured courses root. Preserves lessons and viewing history.')
    return
  }
  if (args.some(argument => argument !== '--missing')) throw new Error('Unknown argument. Use --help for usage.')
  const result = await scanVideoMetadata({
    refresh: !args.includes('--missing'),
    onProgress: event => {
      if (event.status === 'failed') console.error(event.error)
      else console.log(`${event.status}: ${event.filePath} (${event.duration}s)`)
    },
  })
  console.log(JSON.stringify(result, null, 2))
  if (result.errors.length) process.exitCode = 1
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}).finally(() => prisma.$disconnect())
