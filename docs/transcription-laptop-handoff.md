# Laptop transcription handoff

This is an archived handoff for the prepared tools bundle, which predates the Bun migration. Its npm commands apply to that archive. For the current source checkout, use Bun and the commands in [the transcription guide](transcription.md).

The feature is implemented and deployed on the Raspberry Pi. This handoff is for a **new chat running locally on the Ubuntu laptop**, not the remote Pi workspace. No laptop software, files, services, or transcription jobs have been changed by this chat.

## Transfer the prepared tools

On the laptop, confirm `uname -m` reports `x86_64`, then run:

```bash
mkdir -p "$HOME/projects/offlineacademy-transcription"
scp edoardo@192.168.1.130:/home/edoardo/projects/offlineacademy/artifacts/offlineacademy-transcription-tools.tar.gz /tmp/
tar -xzf /tmp/offlineacademy-transcription-tools.tar.gz \
  -C "$HOME/projects/offlineacademy-transcription"
cd "$HOME/projects/offlineacademy-transcription"
npm ci
```

This tools bundle includes the CLI, dependency lockfile, Prisma schema, pipeline tests and Italian speech fixture, and operating guide. It contains no credentials, databases, course media, dependencies, or build output. Use Node.js 22.

## Instructions for the new chat

1. Read `docs/transcription.md`. Prepare a laptop-local whisper.cpp service using the pinned revision/model in that guide. Use the laptop CPU and eight inference threads initially. Avoid changing an existing service on port 8085; choose another free localhost port if necessary.
2. Mount `edoardo@192.168.1.130:/home/edoardo/videolessons` read-only with SSHFS at `$HOME/mnt/pi-courses`. Keep the video library on the Pi. Temporary WAV audio uses about 115 MB per source hour and is cleaned after each lesson.
3. Run the three five-minute benchmarks in the guide: ISS/English, Network/English, and Road to A2/French, all starting at 600 seconds. Save JSON reports and review their transcript text before a full batch. None of the current courses is Italian; Italian is supported for future imports and has a small real-speech smoke fixture.
4. Run the resumable English and French batches in the guide. The `--whisper-url` must point at the **laptop's localhost service**, not the Pi. Output JSONL identifies whole source media by SHA-256 and can be resumed without repeating completed matching results.
5. Copy the completed bundles back to the Pi. Follow the guide's Docker import commands, first with `--dry-run`, then without it. Keep existing results unless replacement is explicitly selected. Check unmatched/failed records and recognition quality before enabling any missing-only backfill on the Pi.

Laptop hardware: Ubuntu x86_64, Intel i7-13700H, Intel Iris Xe, approximately 32 GB RAM. Its processing speed is not yet measured. Inference can run on CPU; the first version does not require GPU setup.

## Pi state at handoff

- Pi LAN address: `192.168.1.130`; app: `http://192.168.1.130:6969`.
- Project: `/home/edoardo/projects/offlineacademy`; source: its `offlineacademy-src` directory.
- Web app and `transcription-worker` are running. Whisper is the existing `whisper_api` container on `whisper_default`.
- Course languages: ISS, Network, Computer networks and cloud technologies, Wireless = `en`; Road_to_A2 = `fr`.
- Automatic new-import transcription is enabled. `TRANSCRIPTION_BACKFILL_EXISTING=false` reserves the existing library for the laptop. The persistent queue cutoff is initialized.
- One full French introduction was generated as a live check: lesson `cmvpf2wu4004apxynq4of66bo`, approximately 125 seconds of media, ready in 25 seconds including queue wait. Its saved text and WebVTT endpoint are working. Other existing lessons remain deferred.
- Before-rollout database backup: `/home/edoardo/projects/offlineacademy/backups/before-transcription-20261104T232507Z/dev.db`.
- Rollback image: `offlineacademy:before-transcription-20261105`.
- Existing course/progress/material counts were preserved and SQLite integrity checked successfully.

Pi SSH ED25519 host fingerprint, read from its local host public key: `SHA256:Y8C296itytTxOvBcBjsOczM0eqLAbwUz+tp9zxDsCVw`.

The incoming laptop SSH setup attempted in this chat remains unresolved and is unnecessary for a new chat operating directly on the laptop. Its `authorized_keys` file did not parse as a valid key file. No further incoming SSH setup is needed to use this pipeline locally.

## Verified checks

From the full Pi source checkout:

```bash
npm run verify:transcription
npm run verify:transcription:pipeline -- --whisper-url http://127.0.0.1:8085
node --import tsx scripts/verify-subtitle-selection.ts
```

The first check uses its own disposable database. The pipeline check can also run in the portable tools bundle; omit `--whisper-url` for deterministic mock-service tests. Production Docker compilation, TypeScript checks, subtitle parsing/selection, portable batch/resume/import, outage/restart handling, and a live Italian speech fixture passed. Browser automation was not available; the rendered lesson page and live HTTP endpoints were checked.
