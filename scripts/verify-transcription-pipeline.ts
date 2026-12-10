import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { appendFile, chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import {
  formatTimestampedTranscript, normalizeTranscriptLanguage, normalizeTranscriptSegments,
  transcriptToVtt, validatePortableTranscriptRecord,
} from '../lib/transcript-format'
import { hashMedia, mediaFingerprint, resolveMediaPath, transcribeMedia } from '../lib/transcription'

function wav(seconds: number, tone: boolean) {
  const bytes = seconds * 16_000 * 2
  const buffer = Buffer.alloc(44 + bytes)
  buffer.write('RIFF', 0); buffer.writeUInt32LE(bytes + 36, 4); buffer.write('WAVEfmt ', 8)
  buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(16_000, 24); buffer.writeUInt32LE(32_000, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36); buffer.writeUInt32LE(bytes, 40)
  if (tone) for (let index = 0; index < bytes / 2; index++) buffer.writeInt16LE(Math.round(Math.sin(index * Math.PI * 2 * 440 / 16_000) * 6000), 44 + index * 2)
  return buffer
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), 'offlineacademy-pipeline-test-'))
  const originalTemp = process.env.TMPDIR, originalTimeout = process.env.WHISPER_TIMEOUT_MS
  process.env.TMPDIR = directory
  const tone = join(directory, 'tone.wav'), silence = join(directory, 'silent.wav')
  await writeFile(tone, wav(2, true)); await writeFile(silence, wav(2, false))
  let requests = 0, mode = 'ok', received: Buffer = Buffer.alloc(0)
  let onRequest: (() => void) | undefined
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      requests++; received = Buffer.concat(chunks)
      assert.equal(Number(request.headers['content-length']), received.length)
      onRequest?.(); onRequest = undefined
      const currentMode = mode
      const send = () => {
        if (response.destroyed) return
        if (currentMode === 'unavailable') { response.writeHead(503); response.end('busy'); return }
        response.setHeader('Content-Type', 'application/json')
        if (currentMode === 'malformed') { response.end('{bad'); return }
        response.end(JSON.stringify({ language: currentMode === 'unsupported' ? 'latin' : 'italian', text: 'Ciao. Questa è una lezione.', segments: [{ start: 0, end: 1, text: ' Ciao. ' }, { start: 1, end: 4, text: 'Questa è una lezione.' }] }))
      }
      if (currentMode === 'delay' || currentMode === 'timeout' || currentMode === 'abort') setTimeout(send, currentMode === 'delay' ? 250 : 1200)
      else send()
    })
  })
  try {
    await new Promise<void>((resolveListen, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolveListen) })
    const address = server.address()
    assert(address && typeof address === 'object')
    const options = { language: 'it' as const, whisperUrl: `http://127.0.0.1:${address.port}`, model: 'ggml-base.bin' }
    const result = await transcribeMedia(tone, options)
    assert.equal(result.language, 'it'); assert.equal(result.outcome, 'ready')
    assert.equal(result.segments[1].end, 2, 'Small decoder overshoot must be clipped to actual audio duration')
    assert.equal(result.text, 'Ciao.\nQuesta è una lezione.')
    const body = received.toString('latin1')
    assert.match(body, /name="language"\r\n\r\nit\r\n/)
    assert.match(body, /name="translate"\r\n\r\nfalse\r\n/)
    assert.match(body, /name="response_format"\r\n\r\nverbose_json\r\n/)
    assert.match(body, /name="token_timestamps"\r\n\r\nfalse\r\n/)
    assert.match(body, /RIFF/)
    assert.equal(formatTimestampedTranscript(result.segments), '[00:00:00] Ciao.\n[00:00:01] Questa è una lezione.')
    assert.match(transcriptToVtt(result.segments), /00:00:01\.000 --> 00:00:02\.000/)
    assert.match(transcriptToVtt([{ start: 0, end: 1, text: '<script>&text' }]), /&lt;script&gt;&amp;text/)
    assert.equal(normalizeTranscriptLanguage('Italian'), 'it')
    assert.equal(normalizeTranscriptLanguage('French'), 'fr')
    assert.equal(normalizeTranscriptLanguage('English'), 'en')
    for (const bad of [[{ start: NaN, end: 1, text: 'x' }], [{ start: -1, end: 1, text: 'x' }], [{ start: 1, end: 0, text: 'x' }], [{ start: 0, end: 10, text: 'x' }]]) {
      assert.throws(() => normalizeTranscriptSegments(bad, 2))
    }
    const requestsBeforeSilence = requests
    const silent = await transcribeMedia(silence, options)
    assert.equal(silent.outcome, 'no_speech'); assert.equal(silent.text, '')
    assert.equal(requests, requestsBeforeSilence, 'Digital silence must not reach Whisper')

    mode = 'unsupported'
    await assert.rejects(() => transcribeMedia(tone, { ...options, language: 'auto' }), /NEEDS_LANGUAGE:/)
    mode = 'unavailable'
    await assert.rejects(() => transcribeMedia(tone, options), /HTTP 503/)
    mode = 'malformed'
    await assert.rejects(() => transcribeMedia(tone, options), /JSON|Unexpected/)

    process.env.WHISPER_TIMEOUT_MS = '3000'; mode = 'delay'
    assert.equal((await transcribeMedia(tone, options)).outcome, 'ready', 'A delayed response must honor the configured long timeout')
    process.env.WHISPER_TIMEOUT_MS = '700'; mode = 'timeout'
    await assert.rejects(() => transcribeMedia(tone, options), /abort|timed out/i)
    process.env.WHISPER_TIMEOUT_MS = '3000'; mode = 'abort'
    const controller = new AbortController()
    onRequest = () => controller.abort(new Error('Interrupted'))
    await assert.rejects(() => transcribeMedia(tone, { ...options, signal: controller.signal }), /abort|Interrupted/i)
    assert.deepEqual((await readdir(directory)).filter(name => name.startsWith('offlineacademy-transcription-')), [], 'Extracted WAV directories must be cleaned after success/error/abort')

    assert.equal(await resolveMediaPath(directory, 'tone.wav'), tone)
    await assert.rejects(() => resolveMediaPath(directory, '../elsewhere.wav'), /escapes/)
    await symlink('/etc/hosts', join(directory, 'escape.wav'))
    await assert.rejects(() => resolveMediaPath(directory, 'escape.wav'), /escapes/)
    const sha = await hashMedia(tone)
    assert.match(sha, /^[a-f\d]{64}$/)
    assert.notEqual(await mediaFingerprint(tone, 'tone.wav', 'en', options.model), await mediaFingerprint(tone, 'tone.wav', 'it', options.model))
    const record = validatePortableTranscriptRecord({ format: 'offlineacademy.transcript', version: 1, task: 'transcribe', mediaSha256: sha, mediaBytes: (await readFile(tone)).length, relativePathHint: 'Course/lesson.wav', ...result, generatedAt: new Date().toISOString() })
    assert.equal(record.segments[1].end, 2)
    assert.throws(() => validatePortableTranscriptRecord({ ...record, relativePathHint: '../escape.wav' }))
    assert.throws(() => validatePortableTranscriptRecord({ ...record, task: 'translate' }))
    assert.throws(() => validatePortableTranscriptRecord({ ...record, mediaSha256: 'bad' }))

    mode = 'ok'
    const course = join(directory, 'Course #1')
    await mkdir(course)
    const lesson = join(course, 'Léçon #1.wav')
    await copyFile(tone, lesson); await chmod(lesson, 0o444)
    const cli = fileURLToPath(new URL('./transcripts.ts', import.meta.url))
    const output = join(directory, 'batch.jsonl')
    const cliArgs = [cli, 'batch', '--courses-root', directory, '--course', 'Course #1', '--language', 'it', '--whisper-url', options.whisperUrl, '--model', options.model, '--output', output]
    const cliOptions = { cwd: resolve(fileURLToPath(new URL('..', import.meta.url))), env: { ...process.env, DATABASE_URL: '', WHISPER_TIMEOUT_MS: '30000' } }
    const exec = promisify(execFile)
    await exec(process.execPath, cliArgs, cliOptions)
    const batchRecords = (await readFile(output, 'utf8')).trim().split('\n').map(line => validatePortableTranscriptRecord(JSON.parse(line)))
    assert.equal(batchRecords.length, 1); assert.equal(batchRecords[0].relativePathHint, 'Course #1/Léçon #1.wav')
    assert.equal(batchRecords[0].mediaSha256, sha)
    const beforeResume = requests
    await appendFile(output, '{"interrupted":')
    const resumed = await exec(process.execPath, [...cliArgs, '--resume'], cliOptions)
    assert.match(resumed.stdout, /"skipped":1/)
    assert.equal(requests, beforeResume, 'Resume must not retranscribe a completed matching hash/configuration')
    assert.equal((await readFile(output, 'utf8')).trim().split('\n').length, 1)
    const englishArgs = [...cliArgs]
    englishArgs[englishArgs.indexOf('--language') + 1] = 'en'
    await exec(process.execPath, [...englishArgs, '--resume'], cliOptions)
    assert.equal((await readFile(output, 'utf8')).trim().split('\n').length, 2, 'Changing processing language must not reuse an incompatible record')
    const benchmarkOutput = join(directory, 'benchmark.json')
    await exec(process.execPath, [cli, 'benchmark', '--courses-root', directory, '--file', 'Course #1/Léçon #1.wav', '--language', 'it', '--whisper-url', options.whisperUrl, '--offset', '0', '--duration', '1', '--output', benchmarkOutput], cliOptions)
    const benchmark = JSON.parse(await readFile(benchmarkOutput, 'utf8'))
    assert.equal(benchmark.results.length, 1); assert.equal(benchmark.results[0].audioSeconds, 1)
    assert.equal(benchmark.results[0].fullSourceDuration, 2)
    assert.equal(typeof benchmark.results[0].text, 'string'); assert(benchmark.results[0].segments.length)
    assert.equal(benchmark.format, undefined, 'Excerpt benchmark reports must not masquerade as importable whole-media transcripts')
    mode = 'unavailable'
    await assert.rejects(() => exec(process.execPath, [...cliArgs.slice(0, -1), join(directory, 'failed-batch.jsonl')], cliOptions), error => typeof error === 'object' && error !== null && 'code' in error && error.code === 1)

    const liveArg = process.argv.indexOf('--whisper-url')
    const liveUrl = liveArg >= 0 ? process.argv[liveArg + 1] : process.env.WHISPER_TEST_URL
    if (liveUrl) {
      const source = fileURLToPath(new URL('./fixtures/transcription/it-ciao.ogg', import.meta.url))
      const padded = join(directory, 'italian-speech.wav')
      await promisify(execFile)('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', source, '-af', 'apad=pad_dur=2', '-ar', '16000', '-ac', '1', padded])
      process.env.WHISPER_TIMEOUT_MS = '120000'
      const italian = await transcribeMedia(padded, { ...options, whisperUrl: liveUrl })
      assert.equal(italian.language, 'it'); assert.equal(italian.outcome, 'ready')
      assert.match(italian.text.toLowerCase(), /ciao/)
      console.log(`Real Italian speech fixture passed: ${italian.text}`)
    } else console.log('Real Italian speech fixture available; live service check skipped (set --whisper-url).')
    console.log('Transcription pipeline checks passed (payload/languages, timestamps, silence, delayed responses, outages, cancellation, cleanup, path safety, portable records, read-only batch/discovery, resume, benchmark CLI).')
  } finally {
    await new Promise<void>(resolveClose => server.close(() => resolveClose()))
    if (originalTemp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = originalTemp
    if (originalTimeout === undefined) delete process.env.WHISPER_TIMEOUT_MS; else process.env.WHISPER_TIMEOUT_MS = originalTimeout
    await rm(directory, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
