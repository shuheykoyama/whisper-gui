# mojiokoshi

A local transcription GUI. Drop audio files into the page, and get a timestamped SRT for each. Everything runs on
your own Mac: the transcription uses [CrispASR](https://github.com/CrispStrobe/CrispASR) with the Cohere
Transcribe 2 model, on the GPU through Vulkan when it is available and on the CPU otherwise. The language is fixed
to Japanese.

Single user, no accounts, nothing leaves the machine.

## Requirements

Developed and tested on a 2019 16-inch MacBook Pro (Intel Core i9, Radeon Pro 5600M) with macOS 26. Apple silicon
has not been tried.

- [Bun](https://bun.sh) (1.4.5 was used) and `ffmpeg` (9.0.1) on your `PATH`. `caffeinate` is part of macOS.
- CrispASR v0.8.57:
  - `crispasr`, the CPU build: the release binary for macOS x86_64.
  - `crispasr-vk`, the GPU build: CrispASR built from source with Vulkan enabled. It needs the Homebrew packages
    `vulkan-loader`, `molten-vk`, `lame` and `opus`. Without it the app still runs, on the CPU.
- The model `cohere-transcribe-2-q8_0.gguf` (2.3 GB, from `cstr/cohere-transcribe-2.0-GGUF` on Hugging Face).
- The Silero VAD model `ggml-silero-v6.3.0.bin` (0.9 MB). CrispASR downloads it into `~/.cache/crispasr/` the first
  time it runs with `--vad`; see Troubleshooting.

By default the app looks for these in the places listed in the configuration table below.

## Install and run

```sh
bun install
bun run start
```

Then open http://127.0.0.1:8787/. Choose or drop files, press 開始, and wait. A finished job offers 開く (shows the
SRT in the page), ログを見る (engine and the time of each stage) and 保存 (downloads the SRT).

## Configuration

All settings are environment variables.

| Variable           | Default                                                                  | Meaning                                              |
| ------------------ | ------------------------------------------------------------------------ | ---------------------------------------------------- |
| `PORT`             | `8787`                                                                   | Port of the page. It listens on 127.0.0.1 only.      |
| `OUT_DIR`          | `./output` (in the repository, git-ignored)                              | Where the finished SRT files are written.            |
| `WORK_DIR`         | `~/.cache/mojiokoshi`                                                    | Temporary files of the running job; removed after it. |
| `MAX_SECONDS`      | `5400`                                                                   | Longest accepted audio (90 minutes).                 |
| `CRISPASR_THREADS` | `8`                                                                      | Threads passed to CrispASR.                          |
| `CRISPASR_BIN`     | `~/.local/bin/crispasr`                                                  | CPU build.                                           |
| `CRISPASR_VK_BIN`  | `~/.local/bin/crispasr-vk`                                               | GPU (Vulkan) build.                                  |
| `CRISPASR_MODEL`   | `~/.local/share/models/cohere-transcribe-2/cohere-transcribe-2-q8_0.gguf` | The ASR model.                                       |
| `VAD_MODEL`        | `~/.cache/crispasr/ggml-silero-v6.3.0.bin`                               | The VAD model.                                       |

## How it works

`scripts/transcribe.sh` runs one file through four stages, one job at a time. ffmpeg converts the audio to 16 kHz
mono WAV; a job longer than `MAX_SECONDS` fails here. CrispASR's Silero VAD (on the CPU) finds the speech slices,
and `scripts/vadpad.ts` widens the start of each slice so quiet openings are kept. `crispasr-vk` then transcribes
the slices on the GPU with word timestamps. If it fails, the job is run again on `crispasr`; if Vulkan is
unavailable it finishes on the CPU by itself, and the job is reported as a CPU fallback either way. Last,
`scripts/ojf2srt.ts` cuts subtitles from the word timestamps. Recognition runs on long slices because short ones
lose context, and the subtitles are cut afterwards. The page polls every two seconds while a job is queued or
running.

## Limits

- Audio up to 90 minutes (`MAX_SECONDS`); longer files fail with the reason in the log.
- One upload request up to 1 GiB, all of its files together.
- One job at a time; the others wait in the queue.
- In the evaluation a 54-minute recording took between 5 and 12.5 minutes on the GPU (identical runs differed by a
  factor of 2.5, the machine throttles when hot) and about 12 minutes on the CPU. No estimate is shown. Other work on
  the Mac slows down while it runs.

## Where files go

Finished SRT files are written to `OUT_DIR` as `<yyyymmdd-hhmmss>-<4 digits>_<name>.srt`. On start, the list is
restored from the SRT files in `OUT_DIR`; restored rows have no log. Uploads and intermediate files live in
`WORK_DIR` while a job runs and are removed afterwards, also when a job fails or is cancelled.

## Privacy

The server listens on 127.0.0.1 and rejects requests with another `Host` or `Origin`. The page loads only files the
server itself serves (htmx and the LINE Seed JP font come from `node_modules`). Transcripts are private data: the
`output/` directory is git-ignored.

## Tests

```sh
bun run check      # tsc (strict), the forbidden-pattern test, and all tests with a fake engine
bun test test/jobs.test.ts
bun run test:e2e   # the real engine; needs bench/audio/clip5.wav (not in the repository)
```

`bun run check` never starts a real engine. `bun run test:e2e` cuts the first two minutes of
`bench/audio/clip5.wav` and runs them through the GPU path, the CPU fallback, cancel and server stop.

## Troubleshooting

- **The job says CPU（フォールバック）.** Open its log: it says whether Vulkan was unavailable or the GPU run failed.
  `crispasr-vk --diagnostics` should list your GPU as `Vulkan0`. The Vulkan loader finds MoltenVK through the files in
  `/usr/local/etc/vulkan/icd.d/` that Homebrew installs.
- **"VAD model not found".** Run `crispasr -f <any wav> --vad --vad-export-raw /tmp/vad.json` once; CrispASR downloads
  the model to `~/.cache/crispasr/`. The app itself never downloads anything, and it never runs without a VAD model.
- **"Failed to start server. Is port 8787 in use?"** Another instance is running. Stop it, or start this one with
  `PORT=8788 bun run start`.
- **"crispasr not found or not executable".** Set `CRISPASR_BIN` and `CRISPASR_VK_BIN` to where you installed them.

## Layout

```
src/        server, job queue, HTML templating, Japanese copy
scripts/    transcribe.sh (the pipeline), vadpad.ts, ojf2srt.ts
public/     page, stylesheet, the small script for the selection row and for drops
test/       tests; fake-crispasr.sh stands in for the engine
docs/       brief.md (the spec of the current work), design/ (mock and design notes)
bench/      the evaluation of the engine (Japanese) and its measurement scripts
```

The evaluation that led to this engine and pipeline is recorded in [bench/README.md](bench/README.md) (Japanese).
