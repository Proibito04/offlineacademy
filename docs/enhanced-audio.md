# Enhanced lesson audio

Video lessons offer **Migliora audio**. The request queues a durable SQLite job;
the user can keep watching, close the page, or reopen it later. **Elaborazione…**
disables duplicate requests. Concurrent requests and workers reuse the same job.
Errors explain how to retry using **Riprova miglioramento audio**.

Once processing finishes, **Audio originale / Audio migliorato** selects which
video version plays. Completion never changes the current version automatically.
Both versions use the existing single video element, including native controls,
subtitles, fullscreen, playback speed, bookmarks, progress, and buffering recovery.
Switching captures and restores time, pause/play state, speed, volume, and mute.
There is no separately synchronized audio element.

## Files and reversibility

The worker first saves the original first audio stream **without re-encoding**.
AAC/ALAC originals use M4A; other codecs use MKA so their compressed packets are
preserved. **Scarica audio originale** downloads this backup.

FFmpeg then creates a video with the improved AAC audio embedded, copying all
non-audio streams and preserving chapters/metadata. Video is not re-encoded.
Only the first audio stream is used; other original audio streams remain in the
source video. MP4 is used for output, or MKV for an MKV source. An incompatible
codec/container combination fails explicitly rather than silently re-encoding
the video.

Course mounts can be read-only, as in the supplied deployment. The original
source stays in the library; the replacement video used by the player and the
audio backup live in app storage. This requires free space approximately equal
to a video copy plus its audio backup. Generation uses temporary space in that
same directory. No input file is overwritten.

Default storage: `enhanced-audio/` next to the SQLite database. Set
`ENHANCED_AUDIO_DIR` to override it. Web and worker must share the same database,
source mounts, storage directory, and permissions. Back up **both SQLite and this
directory**. It is not sufficient to back up the database alone.

Complete video + backup directories are published atomically before committing
the database reference. Files with a changed size or missing backup are not
served. Generated assets use the same visible-lesson checks as lesson materials;
hidden/deleted lessons and obsolete versions return 404. Streaming reuses the
existing bounded, cancellable file stream with byte ranges and HEAD support.

## Worker and setup

Source-built Docker images already contain FFmpeg and ffprobe. Rebuild after
updating the code/schema. The source and Hub Compose files start an audio worker
by default. The optional transcription worker runs only transcription. The outer
installation Compose file's existing worker runs both independent loops, so a
long Whisper request cannot block audio processing. Hub deployments require an
image containing this code before enabling the new worker.

For a local Bun installation:

```bash
bun --bun prisma generate
bun --bun prisma db push
bun run build
# Run alongside the web server as a supervised process:
bun run audio:worker
```

The Docker image uses Bun 1.4.4 and includes FFmpeg. Install `ffmpeg` and `ffprobe` on
PATH, or set `FFMPEG_PATH` / `FFPROBE_PATH`. No Whisper service, API key, network
service, or extra production package is required for audio improvement.
`AUDIO_ENHANCEMENT_TIMEOUT_MS` defaults to six hours.

The existing worker entry point accepts `--audio-only` and
`--transcription-only`; without either flag it runs both queues. Job leases renew
every 30 seconds. A crashed worker's lease expires after five minutes; work is
recovered up to three times, after which the user can retry. Graceful shutdown
cancels FFmpeg and returns its job to the queue. Tokens prevent late workers from
publishing superseded results. An hourly cleanup removes unreferenced results
and abandoned partial directories older than 24 hours.

## Preset and timing

ffprobe identifies the first audio stream, channel count, stream/container start
times, and duration. Only mono and stereo are accepted. Stereo uses exactly
`pan=mono|c0=0.5*c0+0.5*c1`; mono omits it. The subsequent filters are exactly:

```text
aresample=32000,highpass=f=85,lowpass=f=7500,afftdn=nr=6:nf=-45:tn=1,equalizer=f=2500:t=q:w=1:g=2,dynaudnorm=f=500:g=31:p=0.85:m=3:r=0.12,volume=4dB,alimiter=limit=0.85:level=false:latency=true
```

AAC is encoded at 48 kbit/s. The preset retains sample order and silences.
The unchanged voice preset is surrounded by timing filters: `apad=pad_dur=0.025`
feeds the denoiser's tail, then `atrim=start_sample=800` and
`asetpts=PTS-0.025/TB` remove its generated 25ms latency and restore timestamps.
This preserves the original sample count, duration, and leading/trailing silences.
Original timestamps are copied and the container origin is normalized together,
preserving the audio/video offset. The limiter compensates its latency and the
container handles AAC priming. No source silence trimming, async resampling, or
`-shortest` is used. Probing checks codec, channels, rate, frame count, duration,
and stream offset; decoding the generated audio checks for truncated packets.
Source size/mtime/ctime/path and a versioned preset identify stale results.

## Verification

```bash
# Creates its own disposable database and library; never touches live data.
bun run verify:audio

# Optional browser QA (Playwright plus Chromium must be installed):
bun run verify:audio:player
# An existing installation can be used with PLAYWRIGHT_MODULE and CHROMIUM_PATH.
```

The server verification covers the exact preset, real FFmpeg generation,
lossless video/audio-backup packet hashes, stream offsets and audible alignment,
concurrent HTTP requests/workers, page reopen/database reconnection, retry,
missing dependencies, stale results, interrupted leases, range requests, HEAD,
visibility, read-only inputs, scanner reconciliation, and cleanup. Browser QA
covers explicit selection, generation/polling, duplicate clicks, reopening,
play/pause/seek/speed, mute/volume/captions, media errors, end of playback, and
native/custom controls, with a single video element.
