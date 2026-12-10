# Local transcripts and subtitles

OfflineAcademy can use an existing whisper.cpp HTTP service to transcribe lessons in their original language. Successful results live in the persistent SQLite database, including plain text, timed segments, language, model, and the source media identity. The app derives subtitles and both copy formats from that saved result. Course folders can remain read-only, and saved results remain usable when Whisper is stopped.

The full transcript appears at the bottom of the lesson page, after lesson navigation, notes, and references. Use **Copy text** for plain text or **Copy with timestamps** for timed text. Generated captions appear alongside imported subtitle tracks in the video player. Automatic transcription applies to newly imported video and audio lessons; documents and quizzes are excluded.

## Connect the Pi's existing service

The installation at `/home/edoardo/projects/offlineacademy` uses a separate `transcription-worker` container. It shares the app's persistent database and read-only course mounts. Only the worker joins Whisper's existing `whisper_default` Docker network and calls `http://whisper_api:8085/inference`. The web container initializes the schema; the worker waits for its tables before processing jobs.

Set these values in the deployment's `.env`:

```dotenv
WHISPER_URL=http://whisper_api:8085
WHISPER_MODEL=ggml-base.bin
TRANSCRIPTION_ENABLED=true
TRANSCRIPTION_BACKFILL_EXISTING=false
```

`WHISPER_MODEL` identifies the model already loaded by the service. It does not switch the server's model. Keep it accurate so exported metadata and resume checks describe the actual processing configuration.

For the source checkout's stock Compose file, the worker is optional. Start the existing Whisper stack first, then build/start OfflineAcademy with the `transcription` profile:

```bash
cd /path/to/offlineacademy
cp .env.example .env
COMPOSE_PROFILES=transcription ./docker-up.sh
docker compose logs --tail 50 transcription-worker
```

For an existing installation, edit its existing `.env` rather than replacing it. The Docker Hub Compose file supports the same profile once the published image includes this feature. The installation-specific outer Compose file starts the worker without a profile:

```bash
cd /home/edoardo/projects/offlineacademy
docker compose up -d --build
docker compose logs --tail 50 transcription-worker
```

The stock worker expects the external network `whisper_default` and the hostname `whisper_api`. If your service uses different names, update the worker's network and `WHISPER_URL`. Keep the course mount paths identical in both containers; changing only one mount would break media resolution. The stock worker mounts courses read-only even if the web container has writable course mounts for quiz caches.

Jobs are durable and process one lesson at a time. Rescans and repeated requests do not duplicate a matching job. Failed jobs expose a retry action, and interrupted work can resume after a worker restart. A failed regeneration preserves the last successful transcript.

Leave `TRANSCRIPTION_BACKFILL_EXISTING=false` while bootstrapping the existing library on the laptop. The first enabled scan records a queue-start cutoff; lessons already present in the database before that point stay deferred. Newly imported lesson records still enter the queue after a scan, including old media that has never been scanned before. Existing lessons can be requested individually in the app or imported from a portable bundle. Setting backfill to `true` makes a later scan enqueue missing existing lessons on the Pi as well.

## Choose the spoken language

Open a course and choose **Course actions → Transcript language**. Set its spoken language to **English**, **French**, **Italian**, or **Auto detect** and save. Explicit choices are preferable for courses with a known teaching language. Before importing the example bundles below, set `ISS`, `Network`, `Computer networks and cloud technologies`, and `Wireless` to English, and `Road_to_A2` to French. None of the current courses is Italian; Italian is available for future imports.

The multilingual `ggml-base.bin` model supports these languages. Do not substitute an English-only `.en` model when processing French or Italian. Requests use transcription with translation disabled. Language learning videos with mixed speech can still contain recognition mistakes; an explicit course choice does not guarantee accurate transcription of every language switch.

## Initial library: process on the laptop without copying videos

The desktop batch workflow reads the Pi's existing files through read-only SSHFS, performs inference on the laptop, and exports small JSONL result bundles. It does not copy the video library into the laptop's nearly full disk. Only a local model/runtime, one temporary whole-lesson WAV at a time, and the resulting bundles need laptop storage. At 16 kHz mono PCM, the temporary WAV uses approximately 115 MB per hour of source audio, or 280 MB for a 146-minute lesson.

These commands are to be run by the user on the Ubuntu laptop. This project session has no direct access to that PC and does not start laptop jobs. Replace `PI_HOST` with the Pi's SSH hostname or address. The examples assume the library is stored at `/home/edoardo/videolessons` on the Pi and the source checkout at `~/projects/offlineacademy` on the laptop.

### 1. Install tools and mount the library read-only

Install [Bun 1.4.4](https://bun.com/docs/installation) before using the CLI. Then install the remaining Ubuntu tools and mount the source library:

```bash
sudo apt-get update
sudo apt-get install -y sshfs ffmpeg git cmake build-essential curl ca-certificates
mkdir -p "$HOME/mnt/pi-courses" "$HOME/transcript-bundles"
sshfs edoardo@PI_HOST:/home/edoardo/videolessons "$HOME/mnt/pi-courses" \
  -o ro,reconnect,ServerAliveInterval=15,ServerAliveCountMax=3
ls "$HOME/mnt/pi-courses"
df -h "$HOME" /tmp
```

Verify that the expected course directories are visible. Keep the mount available until batch processing finishes. The CLI reads and hashes the original media over SSH; a disconnected mount pauses useful progress and can require rerunning with `--resume`. Full hashing reads the source bytes, but does not save a local copy of each video.

### 2. Start a laptop-local whisper.cpp service

Build the same service implementation on the laptop's x86 CPU and use the same multilingual model. The baseline below uses CPU inference, which also works on the i7-13700H without adding GPU dependencies. The upstream [build instructions](https://github.com/ggml-org/whisper.cpp#quick-start) and [server documentation](https://github.com/ggml-org/whisper.cpp/tree/master/examples/server) describe these commands.

The current Pi service was checked on **5 November 2026**: whisper.cpp revision `080bbbe85230f624f0b52127f1ae1218247989f9`, with `ggml-base.bin` SHA-256 `60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe`. The commands pin that revision and verify the downloaded model before starting the laptop service:

```bash
mkdir -p "$HOME/src"
git clone https://github.com/ggml-org/whisper.cpp.git "$HOME/src/whisper.cpp"
cd "$HOME/src/whisper.cpp"
git checkout --detach 080bbbe85230f624f0b52127f1ae1218247989f9
cmake -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release --target whisper-server -j 4
sh ./models/download-ggml-model.sh base
printf '%s  %s\n' \
  60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe \
  models/ggml-base.bin | sha256sum --check -
git rev-parse HEAD > "$HOME/transcript-bundles/whisper-build.txt"
sha256sum models/ggml-base.bin >> "$HOME/transcript-bundles/whisper-build.txt"
./build/bin/whisper-server -m models/ggml-base.bin \
  --host 127.0.0.1 --port 8085 --threads 8
```

Keep this terminal open and run subsequent commands in another terminal. The checksum check must succeed before starting the service. Recording the revision and model hash makes the laptop run identifiable; the executable is compiled locally for the laptop's architecture. The original 4 November Pi benchmark did not record its revision and model hash at measurement time. The values above identify the service checked on 5 November and do not retroactively establish that earlier benchmark's build identity.

The laptop's `--whisper-url` must be `http://127.0.0.1:8085` for inference to run on the laptop. Pointing it at the Pi would continue to use the Pi's CPU. The app extracts browser videos to 16 kHz mono PCM WAV before submitting them, so the service does not need `--convert` or its own FFmpeg installation.

### 3. Prepare the batch CLI and benchmark three known excerpts

Use a checkout containing this transcription feature:

```bash
cd "$HOME/projects/offlineacademy"
bun install --frozen-lockfile
bun run transcripts benchmark \
  --courses-root "$HOME/mnt/pi-courses" \
  --file ISS/001/video.mp4 --language en \
  --offset 600 --duration 300 \
  --whisper-url http://127.0.0.1:8085 --model ggml-base.bin \
  --output "$HOME/transcript-bundles/benchmark-iss-en.json"

bun run transcripts benchmark \
  --courses-root "$HOME/mnt/pi-courses" \
  --file Network/001/video.mp4 --language en \
  --offset 600 --duration 300 \
  --whisper-url http://127.0.0.1:8085 --model ggml-base.bin \
  --output "$HOME/transcript-bundles/benchmark-network-en.json"

bun run transcripts benchmark \
  --courses-root "$HOME/mnt/pi-courses" \
  --file "Road_to_A2/2-Unité 1 - La vie/2-#1.1 - Le Parcours artistique/video.mp4" \
  --language fr --offset 600 --duration 300 \
  --whisper-url http://127.0.0.1:8085 --model ggml-base.bin \
  --output "$HOME/transcript-bundles/benchmark-road-to-a2-fr.json"
```

These are the same three source intervals as the Pi measurements below: each starts ten minutes into the lesson and covers five minutes. Benchmark reports include timing, text, and segments for review, and do not create complete-lesson import records. Inspect all three reports before starting long runs. If folder names differ, use the actual media-relative path shown by the mounted library. Use fresh output filenames when repeating a benchmark. Use `--language it` only for a future source that actually contains Italian speech.

### 4. Process and export each language group

Run known-language courses separately. Each batch appends complete lesson records to its output bundle:

```bash
bun run transcripts batch \
  --courses-root "$HOME/mnt/pi-courses" \
  --course ISS --course Network \
  --course "Computer networks and cloud technologies" --course Wireless \
  --language en \
  --whisper-url http://127.0.0.1:8085 --model ggml-base.bin \
  --output "$HOME/transcript-bundles/english-courses.jsonl" --resume

bun run transcripts batch \
  --courses-root "$HOME/mnt/pi-courses" \
  --course Road_to_A2 --language fr \
  --whisper-url http://127.0.0.1:8085 --model ggml-base.bin \
  --output "$HOME/transcript-bundles/road-to-a2-fr.jsonl" --resume
```

Repeat `--course` to include additional courses with the same spoken language, or use separate bundles when choosing a different language or model. `--resume` reuses complete results matching the source hash and processing configuration. Rerun the same command after interruption; an unfinished lesson is processed again from the start. Each temporary whole-lesson WAV is deleted after its request; ensure the temporary filesystem has space for the longest selected lesson. `WHISPER_TIMEOUT_MS` defaults to two hours per request; it and `FFMPEG_PATH`/`FFPROBE_PATH` can override the timeout or executable locations when needed.

### 5. Transfer bundles and import them on the Pi

Copy the small output files back to the deployment directory:

```bash
ssh edoardo@PI_HOST 'mkdir -p /home/edoardo/projects/offlineacademy/transcript-bundles'
scp "$HOME/transcript-bundles/english-courses.jsonl" \
  "$HOME/transcript-bundles/road-to-a2-fr.jsonl" \
  edoardo@PI_HOST:/home/edoardo/projects/offlineacademy/transcript-bundles/
```

On the Pi, scan the library in the app first so local lesson records exist. Set the destination course's transcription language to match the bundle's requested language. Portable imports retain their actual model identity, which can differ from `WHISPER_MODEL`; that setting selects future Pi generation. Fresh imported results remain valid across changes to the default generation model, and normal rescans preserve them. An explicit regeneration request can replace them using the configured Pi service. The following one-off import container uses the same image, database, and course mounts as the worker; only the bundles need an additional read-only bind mount:

```bash
cd /home/edoardo/projects/offlineacademy
docker compose run --rm --no-deps \
  --volume "$PWD/transcript-bundles:/bundles:ro" \
  --entrypoint bun \
  transcription-worker /app/scripts/transcripts.ts import \
  --input /bundles/english-courses.jsonl --dry-run

docker compose run --rm --no-deps \
  --volume "$PWD/transcript-bundles:/bundles:ro" \
  --entrypoint bun \
  transcription-worker /app/scripts/transcripts.ts import \
  --input /bundles/english-courses.jsonl
```

Repeat validation and import for the French bundle. Inspect the import summary for invalid or unmatched records before the real import. Existing different results are preserved unless you explicitly supply `--replace`. Imported results fence obsolete queued work so a late worker response cannot replace the imported transcript. Refresh a lesson to verify the complete text, both copy formats, and generated subtitles.

After all batches finish, unmount the library on the laptop and stop its temporary Whisper process with Ctrl+C:

```bash
fusermount3 -u "$HOME/mnt/pi-courses"
```

### Portable bundle format

Each JSONL line is an independent versioned `offlineacademy.transcript` record. It contains the complete original media's SHA-256 and byte size, a relative-path hint, text, timed segments, requested/detected language, model, duration, completion outcome, and generation time. Timestamps use seconds on the original lesson timeline. There is no machine-specific database ID, absolute course path, or mtime dependency.

Imports verify content identity against local media before attaching results. Moving or renaming an unchanged media file remains compatible; recompressing or remuxing changes its byte identity. More than one lesson can legitimately reference the same media bytes. Plain text, timestamped copy, and WebVTT are generated from the same saved result; separate text and caption files are unnecessary.

## Measured Pi performance

On 4 November 2026, three five-minute excerpts were processed sequentially by the existing four-core ARM Cortex-A76 service using `ggml-base.bin` and an explicit spoken language. Audio extraction took approximately 0.5–1.0 seconds per excerpt:

| Language and source | Audio | Whisper inference | Projected inference for one hour |
| --- | ---: | ---: | ---: |
| English, ISS | 300 s | 46.018 s | 9.2 min |
| English, Network | 300 s | 37.012 s | 7.4 min |
| French, Road to A2 | 300 s | 50.013 s | 10.0 min |

The [benchmark summary](benchmarks/whisper-base-rpi-2026-11-04.json) retains the measured timings. One-hour values are linear projections, not full-lesson benchmarks; hashing, reading through SSHFS, retries, temperature, and shared service load add time. Laptop performance has not been measured and should be checked with the benchmark command.

The samples also exposed quality limits. Auto detection labelled one English excerpt as Latin. A different, nearly silent source excerpt produced repetitive invented text. An exploratory Network run incorrectly forced Italian on English speech; it is excluded from the table and is not an Italian-language benchmark. The English and French outputs still contain recognition mistakes, and no reference transcript was available for a numerical accuracy score. Explicit language settings, conservative silence suppression, and timestamp normalization address the observed integration issues, but do not make automatic transcripts error-free. Small timestamp overshoots are clipped to the source interval before subtitles are generated.

## Persistence and operations

Back up `prisma_data` with the rest of the app database; it contains successful transcripts and job state. Course rescans do not delete generated results, and course files are never rewritten to attach generated captions. Portable bundles can be retained independently as a second copy of completed results.

Stopping Whisper prevents new recognition but does not affect saved transcripts, copy buttons, or generated subtitles. The browser still needs access to OfflineAcademy to fetch database-backed results; this feature does not add disconnected-browser PWA caching.

For a local Bun deployment, run the web server and worker as separate managed processes with the same `DATABASE_URL` and `COURSES_ROOT`:

```bash
bun run transcription:worker
```

Use `http://127.0.0.1:8085` when Whisper runs directly on that same host. The Docker hostname `whisper_api` resolves only on the configured Docker network.

## Verification

Run the queue/storage/API regression checks and deterministic media-pipeline checks from the source checkout:

```bash
bun run verify:transcription
bun scripts/verify-transcription-pipeline.ts
bun scripts/verify-subtitle-selection.ts
```

The pipeline checks use real FFmpeg with a local mock HTTP service, without loading a recognition model or transcribing the library. They exercise multipart submission, language and translation parameters, silence suppression, timestamp clipping, failure/timeout handling, source identity, path boundaries, and temporary-file cleanup. The queue/storage/API verifier creates its own disposable SQLite database for persistence, deduplication, lease recovery, import, rescan, and subtitle behavior. Subtitle selection checks cover caption changes without interrupting playback. An optional small Italian speech smoke test can use a running service; it does not process the library or measure lecture accuracy:

```bash
bun scripts/verify-transcription-pipeline.ts --whisper-url http://127.0.0.1:8085
```

To validate Compose configuration without starting services:

```bash
docker compose config --quiet
```
