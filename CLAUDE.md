# mojiokoshi

Local transcription GUI: upload audio in the browser, get a timestamped SRT. Bun + TypeScript + htmx 4; the
transcription runs locally with CrispASR (Cohere Transcribe 2), GPU (Vulkan) first and CPU as fallback.
Single user, 127.0.0.1 only. Current work item: `docs/brief.md`. Engine evaluation: `bench/README.md` (Japanese, leave as is).

## Commands

- `bun run start`: serve on http://127.0.0.1:8787/
- `bun run check`: tsc strict, the forbidden-pattern test and `bun test`, all with the fake engine (no real engine runs)
- `bun test test/jobs.test.ts`: one file
- `bun run test:e2e`: real engine, `E2E=1` only; read the prohibitions below first

## Rules

- Version control is jj only. Never run git commands (denied in `.claude/settings.json`). One logical change per jj change.
- UI copy is Japanese. Docs, code comments, test names and commit messages are English.
- Render HTML only through `html` and `esc()` (`src/html.ts`).
- For UI work read `docs/design/DESIGN.md` and use the tokens in `public/style.css`. Do not use design-generation skills.
- No new dependency, language or runtime without asking.

## Prohibitions

- Never modify `~/whisper.cpp`, the CrispASR checkout or build, or the models.
- No Metal. GPU means `crispasr-vk` (Vulkan) only.
- No recording of an hour or more. Real-engine tests use only the 2-minute clip cut from `bench/audio/clip5.wav`
  into a temp file; never commit audio. One real engine at a time; check `pgrep -fl crispasr` first.
- Never modify, delete or list `~/Downloads/whisper/`, `~/.cache/whisper-gui/` or `output/`. Tests use temp `OUT_DIR` and `WORK_DIR`.
- `output/` holds private transcripts. Do not read it (Read is denied), do not commit it (git-ignored), and do not
  write scripts that print its files.

## Gotchas

- GPU success is detected from a stderr line starting `crispasr_init_gpu_backend: using preferred GPU backend: Vulkan`
  (device 0 prints `Vulkan0`), not from the exit code: `crispasr-vk` exits 0 and runs on the CPU when Vulkan is unavailable.
- The engine's stdout is the transcript. It is discarded and never logged.
- `--require-vad` makes a broken VAD model fail; without it the run reports "no speech" and exits 0.
- `scripts/transcribe.sh` runs under macOS `/bin/bash` 3.2 as a process-group leader; cancel and server stop signal
  the whole group. Keep it bash 3.2 compatible.
- Environment variables, their defaults and the other verified engine facts: `docs/brief.md` section 14.
