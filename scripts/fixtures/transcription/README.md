# Italian speech fixture

`it-ciao.ogg` is the unmodified Italian pronunciation of “ciao” by Wikimedia
Commons contributor **Fibonacci** (6 June 2005).

- Source: https://commons.wikimedia.org/wiki/File:It-ciao.ogg
- Original: https://upload.wikimedia.org/wikipedia/commons/3/37/It-ciao.ogg
- License: [Creative Commons Attribution-ShareAlike 3.0 Unported](https://creativecommons.org/licenses/by-sa/3.0/).
- SHA-1: `7c4d416ce322d7d91b43f2efba8b238e51dedb45`.

The recording remains under that license, independently of the surrounding
application code. The optional live check adds temporary silence padding so
Whisper can process the short recording; it does not modify this source file.
This is a real-speech integration smoke test, not a benchmark of Italian lecture
recognition accuracy.

Run deterministic pipeline checks:

```sh
bun scripts/verify-transcription-pipeline.ts
```

Include the real Italian speech check against an existing Whisper service:

```sh
bun scripts/verify-transcription-pipeline.ts --whisper-url http://127.0.0.1:8085
```
