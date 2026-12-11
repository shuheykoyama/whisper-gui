# mojiokoshi — implementation brief (v3)

> This file is the spec for the current round of work. Read it fully, then read `CLAUDE.md`,
> `bench/README.md` (engine evaluation record, Japanese, leave as is), `docs/design/DESIGN.md` (design rules)
> and open `docs/design/mock.html` in a browser. This brief replaces the previous `docs/brief.md`. Before overwriting, diff the old one
> against this one and keep any verified fact (engine paths, markers, exit codes) that is missing here
> by moving it into `CLAUDE.md` or the code comments.

## 0. Status

Finished on 2026-12-12. Steps 0 to 6 of section 10 are each one jj change, and the fixes found on the way are
separate changes after them. `bun run check` (119 tests, fake engine) and `bun run test:e2e` (5 tests, real
engine, the 2-minute clip) pass.

Shipped:

- The app is called mojiokoshi (package, title, log prefix, tests, work dir `~/.cache/mojiokoshi`).
- The dark design of `docs/design/mock.html`: tokens in `public/style.css`, LINE Seed JP served locally from
  `@fontsource/line-seed-jp` (OFL-1.1, weights 400 and 700, sliced by unicode-range), the drop zone with its
  selection row (`public/app.js`, 29 lines). Only the button opens the file dialog; dropping on the zone is handled
  in `app.js`.
- The job list: sections, overall progress with the elapsed time, the stage sentences, a log per job, an SRT view in
  the page, the 10-item limit with もっと見る. Which panels are open is kept on the server, so a poll renders them
  again.
- `transcribe.sh` names the engine while recognition runs and says why the CPU did the work.
- `./output/` is the default output directory (git-ignored, reading it is denied for the agent); editing
  `~/whisper.cpp` and `~/Downloads/whisper` is denied too (checked: only the bare-directory form blocks files below it).
- `README.md`, `CLAUDE.md` and this brief, in English.

Checked how:

- Browser (Claude in Chrome): the computed styles of 39 element pairs of the app against the mock, in the states
  idle, files selected, running (collapsed and expanded), queued, success with SRT view, success with log (GPU and
  CPU fallback), no speech, failed with log, and the 10-item list. The remaining differences come from content. A job
  finishing in the background did not close an open SRT view or clear the text selected in it.
- Two things only the browser showed, both fixed: sections without ids made morph move every finished card (and clear
  the selection), and `span` and `a` buttons were content-box, 66 and 64 px high instead of 45 and 44.
- An independent review of the whole diff by a fresh agent; its real findings are fixed.

Not verified: loading the model with a cold page cache, recordings of an hour or more, a Vulkan device lost during
a run, the page in a browser other than Chrome. `/verify` exists, but only the user can run it.

Left to the user: rename the repository directory and the GitHub repository (commands in section 3), and decide what
to do with `~/.cache/whisper-gui` and `~/Downloads/whisper/`, which hold real data from earlier runs and were not touched.

## 1. What this round does

1. Rename the app from `whisper-gui` to **mojiokoshi**.
2. Replace the UI with the approved dark design (`docs/design/mock.html`) and Obsidian-style color tokens.
3. Show overall progress and elapsed time, descriptive stage names, per-job logs, and an in-page SRT viewer.
4. Move the output directory into the repo (`./output/`, git-ignored).
5. Bring `CLAUDE.md`, this brief and `README.md` up to date, in English.

The transcription pipeline itself (CrispASR, GPU first with CPU fallback) is already implemented and verified.
Do not change it except where this brief says so.

## 2. Settled decisions

| Topic                                                                | Decision                                                                                                                      |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Name                                                                 | `mojiokoshi`                                                                                                                  |
| Theme                                                                | Dark only. Remove `light-dark()` and any light palette. `color-scheme: dark`.                                                 |
| Font                                                                 | LINE Seed JP, weights 400 and 700, served locally (section 7). No Google Fonts or other CDN at runtime.                       |
| Start flow                                                           | Choose files, then press 開始. Not auto-start.                                                                                |
| Finished list                                                        | Latest 10 shown. "もっと見る" reveals the rest.                                                                               |
| Serial queue                                                         | Unchanged. At most one job runs. The 実行中 section therefore holds at most one job.                                          |
| Overall progress                                                     | Weighted: convert 2%, VAD 1%, ASR 96% (proportional to slice progress), SRT 1%.                                               |
| Elapsed time                                                         | Whole-job elapsed time since the job started running, shown next to the percentage.                                           |
| After a restart                                                      | Jobs are restored from `output/*.srt`. Restored rows have no engine info and no log, and show no "ログを見る" button.         |
| Output dir                                                           | `<repo>/output/` by default (resolved from the repo root, not the cwd). `OUT_DIR` still overrides.                            |
| Work dir                                                             | `~/.cache/mojiokoshi/` (was `~/.cache/whisper-gui/`).                                                                         |
| Port, binding, Origin/Host checks, 1 GiB request limit, 90 min limit | Unchanged.                                                                                                                    |
| Limits shown in the UI                                               | Derived from config constants, never hard-coded in the template.                                                              |
| Accent color as text                                                 | Yes (links, current stage label). Known contrast is about 4.0:1 on `#1c1c1c`; accepted by the user. Keep underlines on links. |

## 3. Rename

- In the repo: `package.json` name, `<title>`, headings, log prefixes, test names, docs, comments, the work
  dir path, and any string that names the app. Search with `grep -ri "whisper"` and classify every hit.
  Rename app-name uses. Keep historical or factual uses (the evaluation record in `bench/`, mentions of
  whisper.cpp as the previous engine, the user's fish function `transcribe_whisper`). Do not touch
  `~/whisper.cpp`.
- Do NOT rename the repository directory yourself (your session runs inside it). When everything else is
  done, print the exact commands the user should run (a `mv` of the ghq path `.../shuheykoyama/whisper-gui`
  to `.../mojiokoshi`; jj needs nothing special because the repo moves with the directory). If a remote is
  configured, say so instead of guessing. Checked in step 0: `origin` is `git@github.com:shuheykoyama/whisper-gui.git`,
  a public GitHub repository, with `main` pushed at the `CLAUDE.md` commit. Commands for the user:
  `gh repo rename mojiokoshi -R shuheykoyama/whisper-gui`, then
  `jj git remote set-url origin git@github.com:shuheykoyama/mojiokoshi.git` (GitHub redirects the old URL), then
  the local `mv`. Done by the user on 2026-12-12.
- Old leftovers (`~/.cache/whisper-gui`, `~/Downloads/whisper/`) are the user's. Both exist (created 2026-12-01
  by a normal run) and hold real data. Never delete, move, or list them; mention them in the final report.

## 4. UI specification

`docs/design/mock.html` is the visual source of truth. Values to reproduce: colors, sizes, spacing, radii,
copy. It is a static mock showing many states at once; the real page renders each job in one state.
Do not copy its inline `style=""`; put styles in `public/style.css`.

### 4.1 Layout (top to bottom, single column, max width 720 px, centered)

1. `<h1>` mojiokoshi.
2. Upload area: dashed drop zone, title, a muted line `m4a / mp3 / ogg / flac / wav　・　最大{N}分 / {SIZE}`
   (N from `MAX_SECONDS`, SIZE from the request-size limit, e.g. `1GiB`), and a "ファイルを選ぶ" button.
   Below it, a "選択中" row (hidden until files are chosen) with the file name(s), "取り消し" and
   the primary "開始" button.
3. Sections, shown only when non-empty: 実行中, 待機中, 完了. With no jobs at all, keep the existing
   empty-state copy and its test.
4. 完了: newest first, latest 10; then a centered underlined text button "もっと見る" (when expanded: "閉じる").

### 4.2 Copy

| Where           | Text                                                                            |
| --------------- | ------------------------------------------------------------------------------- |
| Drop zone title | 音声ファイルをここに落とす                                                      |
| Buttons         | ファイルを選ぶ / 取り消し / 開始 / キャンセル / 保存                            |
| Toggle buttons  | 開く ↔ 閉じる, ログを見る ↔ ログを閉じる                                        |
| Badges          | 成功 (green), 失敗 (red), 音声なし (muted, shown next to 成功 for a 0-byte SRT) |
| Progress label  | `{percent}%（{elapsed}）`, elapsed as `m:ss`, or `h:mm:ss` from one hour        |

Stage lines. Running label is shown on the collapsed summary, with a spinner. The expanded list shows the
finished stages (done text) and then the current stage (running text again).

| Stage   | Running                                               | Done                                                 |
| ------- | ----------------------------------------------------- | ---------------------------------------------------- |
| convert | 音声を 16 kHz モノラル WAV に変換しています…          | 音声の 16 kHz モノラル WAV への変換完了！            |
| vad     | VAD（Silero）で発話区間を検出しています…              | VAD（Silero）による発話区間の検出完了！              |
| asr     | Cohere Transcribe 2（{GPU/CPU}）で音声認識しています… | Cohere Transcribe 2（{GPU/CPU}）による音声認識完了！ |
| srt     | 単語タイムスタンプから SRT 字幕を作成しています…      | SRT 字幕の作成完了！                                 |

The engine in parentheses is omitted until the engine is known (it is known once the GPU marker appears or
the CPU path is taken). Short stage names for the log: 変換 / VAD / 音声認識 / 字幕作成.

### 4.3 Behavior

- Spinner rotates (CSS only); disabled under `prefers-reduced-motion`. The progress bar has no animation: it
  only moves with the value.
- Cancel: unchanged semantics (running job asks for confirmation, queued does not).
- 開く: shows the SRT inside the page, below the row (escaped text in a `<pre>`). 保存: the existing download link.
- ログを見る: shows the log panel (4.4) below the row. Failed jobs have only this button.
- Panels and the running card's stage list must stay open while the list is polled. See section 6.
- Clickable area of the stage summary is the spinner and the text only.

### 4.4 Log content

Success: 結果 成功; 実行系 `GPU` / `CPU` / `CPU（フォールバック）`; a reason line for fallbacks
(`GPU を使えなかったため、CPU で処理しました` when it silently ran on CPU,
`GPU での実行が失敗したため、CPU で再実行しました` when it was re-run after a non-zero exit);
処理時間 `合計 m:ss`, then `変換 m:ss / VAD m:ss / 音声認識 m:ss / 字幕作成 m:ss`.
Failure: 結果 失敗; 失敗した段階 (short stage name); 処理時間 (until failure); エラー (the last 5 lines of stderr,
as today).
Do not add file size, start time or raw engine output. The error text is the real stderr tail, so it differs from
the mock's illustrative line (the script prints `error: audio is longer than the limit of 5400 seconds`).

## 5. Server and data changes

- Per job, track: current stage, per-stage durations (already logged), engine (`gpu` | `cpu-fallback` | unknown;
  unknown means no engine ran, e.g. no speech, or the job was restored; a plain `cpu` run does not exist in the
  pipeline), fallback reason (`unavailable`: `crispasr-vk` exited 0 but ran on the CPU by itself; `failed`: it
  exited non-zero and the job was re-run on `crispasr`), failed stage, start time, overall progress.
- `scripts/transcribe.sh` must report two things it does not report today: the engine as soon as it is known
  (today `engine:` is printed after the ASR stage ends, yet the mock shows `（GPU）` while recognition runs; the
  moment is the GPU marker, the CPU warning, or the start of the re-run), and the fallback reason. The knowledge
  of the marker text stays in the script only.
- Overall progress = sum of finished stage weights + current stage weight × its fraction. ASR fraction comes
  from the existing `progress = N% (i/n slices)` marker; before the first marker it is 0. Never decrease.
- New or changed routes (all fragments are built with `html()` and `esc()`; never return SRT or log text as
  `text/html` unescaped, and never insert `text/plain` into the DOM):
  - the job-list fragment gains the new structure (sections, 10-item limit, expanded flags);
  - an SRT view fragment (escaped `<pre>`), a log fragment, a toggle for each panel and for 全件表示;
  - `GET /jobs/:id/srt` (download) keeps its current behavior and headers.
- Keep Host/Origin checks on every new route; POSTs keep the Origin requirement.
- Everything is single-user and local, so per-job UI flags (panel open/closed, show-all) may live in server
  memory next to the job. They reset on restart. This is the preferred way to keep panels open across polls.

## 6. htmx and polling constraints

- htmx 4 with `outerMorph`, polling every 2 s only while a job is queued or running. Keep that.
- The poll must not close a panel or collapse the stage list the user opened. Verify this in a browser, not
  only in tests: open the SRT view of a finished job while another job runs, wait several polls, check that
  the panel and any text selection survive. Fix the root cause. If you cannot make it work without client JS,
  say so (section 12).
- A native `<details>` toggles on the client only, and the next morph would reset `open` to the server's value.
  So every toggle, the stage list included, is a `<button aria-expanded>` that POSTs to the server, which renders
  the open state.
- No SPA framework, no client-side templating, no `innerHTML`.
- Pre-approved: one small vanilla file `public/app.js` (about 40 lines, no dependencies, no `innerHTML`,
  use `textContent`) for the selection row and for drops: show chosen file names, "取り消し" clears the input,
  "開始" is enabled only when files are chosen, files dropped on the zone go into the input. The real
  `<input type="file" multiple>` lies over the "ファイルを選ぶ" button only (inside its `<label>`), so only the
  button opens the dialog and, without JS, only the button works (changed by the user on 2026-12-12; the brief had
  asked for the input over the whole zone). Serve it like the other static files and add it to the static-file
  test.
- Upload still posts multipart to `POST /jobs`; "開始" is the submit button.

## 7. Design tokens and font

- One-time instruction: define these CSS custom properties at the top of `public/style.css` and copy every other
  visual value (sizes, spacing, radii) from `docs/design/mock.html`. After this round `style.css` is the single
  source of truth for the values; do not copy them into docs. `docs/design/DESIGN.md` holds only intent and
  decisions. Names follow Obsidian's published CSS variables where one exists (docs.obsidian.md, CSS variables,
  Colors); which element uses which token is this project's choice, not Obsidian's, so say nothing else in comments.
  `--color-base-00 #1c1c1c` (cards, drop zone), `--color-base-20 #282828` (page, buttons, panels),
  `--color-base-30 #333333` (borders, bar track), `--color-base-40 #555555` (button borders, spinner track),
  `--color-base-50 #666666` (dashed border), `--color-base-70 #b3b3b3` (muted text), `--color-base-100 #dadada`
  (text), accent `hsl(258 88% 66%)` ≈ `#8a5cf5`, `--color-green #44cf6e`, `--color-red #fb464c`.
  Text on the accent is white.
- Font stack: `'LINE Seed JP', -apple-system, 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', system-ui, sans-serif`;
  `<pre>` uses `ui-monospace, 'SF Mono', Menlo, monospace`.
- LINE Seed JP (SIL OFL), weights 400 and 700 only, served locally. Candidate: the npm package
  `@fontsource/line-seed-jp` as a devDependency, served from `node_modules` by an allow-listed route, the same
  way `/htmx.js` already is. Verify before adopting: package exists, license is OFL, the Japanese glyphs are
  complete for UI text, total shipped size is reasonable, and files are loaded lazily by `unicode-range`.
  If it does not fit (huge, missing weights, wrong license), stop and ask with two alternatives.

## 8. Output directory, git and permissions

- Default `OUT_DIR` is `<repo>/output/`. Create it on startup if missing. Tests always use temp dirs and
  must never touch `./output/`.
- Add `output/` to `.gitignore`.
- Transcripts are private. Add permission deny rules in `.claude/settings.json` (merge with the existing
  rules, keep `Bash(git *)` denied): `Read(./output/**)`. Mention in `CLAUDE.md` that `output/` holds private
  content and must not be read, listed for content, or committed. Deny rules do not stop a script that opens
  the files; do not write scripts that print their contents. Keep the enforced set small: also deny `Edit` on
  `~/whisper.cpp/**` and `~/Downloads/whisper/**` only if you can confirm the rule works (ask yourself to edit a
  scratch path under it and see the block); otherwise leave those two to section 11.
- The user moves existing SRTs from `~/Downloads/whisper/` by hand if they want them listed. Do not.

## 9. Documents to produce (English)

- `CLAUDE.md`: rewrite from the current file, as short as it can be (hard cap about 100 lines). Vendor guidance
  agrees (Anthropic, OpenAI, Cursor, Google, GitHub): short and accurate beats long; write only what the agent
  cannot work out from the code; reference files instead of copying them. A 2026 study of coding agents found
  that context files with repo overviews and extra requirements raised cost without raising success, and helped
  mainly for non-standard practices. So: no file map, no pipeline walkthrough, nothing a test or linter already
  enforces (strict TS, no `any`, no `innerHTML` are enforced by the forbidden-pattern test and tsconfig).
  Contents: what the app is (two lines); commands (`bun run start`, `bun run check`, one test file,
  `bun run test:e2e`); non-obvious rules (jj only; the prohibitions in section 11; UI copy Japanese, docs
  English; render HTML only through `html` and `esc()`; for UI work read `docs/design/DESIGN.md` and use the
  `public/style.css` tokens); gotchas (engine stdout is discarded; GPU success is detected from the stderr marker,
  not the exit code; `--require-vad`; Metal is forbidden; `output/` is private; the 2-minute sample comes from
  `bench/audio/clip5.wav`, never committed). Remove everything that went stale (whisper.cpp as the engine,
  `~/Downloads/whisper`, `WHISPER_*`, `nice`, GPU prohibition). Add a rule later only when a mistake repeats.
  Do not import this brief with `@`; reference it by path.
- `docs/brief.md`: this file, with section 0 changed to a "status" note once the work is done
  (what shipped, what is deferred).
- `README.md` (new, for humans, English): what it does; requirements (macOS, Bun, ffmpeg, CrispASR build,
  models and where they live); install and run; configuration table (env vars with defaults); how the pipeline
  works in one paragraph; limits (90 min, request size, one job at a time); where files go; privacy (local only,
  127.0.0.1); tests; troubleshooting (GPU fell back to CPU, VAD model missing, port in use); project layout;
  link to `bench/README.md` for the evaluation. Describe only what is verified.

## 10. Steps (one jj change each, `bun run check` green after each)

- [x] 0. Reconcile before editing: this brief was written without access to the repo. Read the code and the old docs,
      then list every place where the brief disagrees with reality (paths, names, behavior, counts). Fix small
      ones in the brief yourself; ask (section 12) only if a decision changes scope. No edits to code in this step.

After each step, tick it here (`[x]`) so a fresh session can resume from this file and `jj log`.

- [x] 1. `docs`/`chore`: rename in-repo, `.gitignore`, `.claude/settings.json`, rewrite `CLAUDE.md`, place
      `docs/design/DESIGN.md`, `mock.html` and `mock.png` (this brief was committed in step 0). Default `OUT_DIR` and
      work dir move here. `bun.lock` carries the old workspace name and is regenerated by `bun install`.
- [x] 2. `style`: tokens, local font, static markup and CSS matching the mock (no new behavior yet).
- [x] 3. `feat(jobs)`: overall progress, elapsed time, stage text, engine and reason, failed stage, log data. Unit tests.
- [x] 4. `feat(ui)`: sections, 10-item limit and toggle, SRT view and log panels, panel state, selection row and
      `public/app.js`. Server tests for each new route and for escaping (markup in file names, in SRT text, in
      the error text must render as text).
- [x] 5. `test(e2e)`: extend the real-engine E2E (2-minute sample only, one engine at a time) to cover the new
      fields (overall progress reaches 100, log has engine and times).
- [x] 6. `docs`: `README.md`, final `CLAUDE.md`/brief status, rename report.

## 11. Prohibitions (carried over)

- Do not modify `~/whisper.cpp`, the CrispASR checkout/build, or the models.
- No Metal. GPU means `crispasr-vk` with Vulkan only.
- Do not run recordings of an hour or more. Real-engine tests use only the 2-minute clip cut from
  `bench/audio/clip5.wav`; never run two real engines at once; check for leftover processes before E2E.
- Do not modify or delete files in `~/Downloads/whisper/`, `~/.cache/whisper-gui/` or `output/`.
  Tests use temp `OUT_DIR`/`WORK_DIR`.
- No git commands. jj only.
- Do not read `output/`.

## 12. Ask the user (briefly: situation, 2 or 3 options with weaknesses, your recommendation) when

- a new dependency, language or runtime would be added (other than the pre-approved font package and `public/app.js`);
- a change needs more than about 100 lines or more than one new file beyond what this brief lists;
- panels cannot be kept open across polls without more client JS than `public/app.js` allows;
- the font package does not fit (section 7);
- the real engine hangs, leaves processes behind, or GPU becomes unusable;
- facts in this brief contradict what you observe and a doc fix alone is not enough;
- you hit the same failure three times.

## 13. Definition of done

1. `bun run check` passes; `bun run test:e2e` passes with the real engine on the 2-minute clip (GPU path and
   forced silent-CPU path).
2. Visual check against the mock, with evidence: run the app with the fake engine, open it and
   `docs/design/mock.html` in a real browser (Claude in Chrome via `claude --chrome`, or any tool you have; if
   `file://` is blocked, serve the mock from a throwaway static server bound to 127.0.0.1). Take screenshots of
   each state: idle, files selected, running (collapsed and expanded), queued, success with SRT view, success
   with log (GPU, fallback), silent, failed with log, and the 10-item limit with "もっと見る". Compare each with
   the mock and fix differences in layout, color, spacing and copy. Keep screenshots outside the repo
   (they are not deliverables). In the report, list the states compared and the differences left. If you have
   no browser tool, say so and list exactly what the user should look at.
3. Panels survive polling (section 6) and escaping tests pass.
4. `grep -ri whisper` leaves only intentional hits; the list is in your report.
5. Docs are English and current; nothing mentions removed behavior.
6. Independent review: use a fresh subagent (or `/code-review`) to review the whole diff against this brief:
   every requirement implemented, every route escaped, tests for each new route, nothing beyond the brief.
   Fix real gaps; ignore style. Then run `/verify` once. Include both results in the report. (`/verify` exists but is reserved for the
   user; the Skill tool refuses it. Ask the user to run it.)
7. Report: jj log; what was verified and how; what was not verified (cold-cache model load, hour-long runs,
   Vulkan device loss, real-engine server SIGKILL if untested); the commands for the user to rename the repo
   directory; leftovers to clean (`~/.cache/whisper-gui`, `~/Downloads/whisper/`).

## 14. Verified facts carried over from the previous brief

- Engine: CrispASR v0.8.57 with Cohere Transcribe 2 (Q8_0, 2.3 GB). `crispasr` (CPU) is the release build:
  `~/.local/bin/crispasr` -> `~/.local/opt/crispasr/v0.8.57/crispasr`. `crispasr-vk` (GPU) is a self-built Vulkan
  build: `~/.local/bin/crispasr-vk` -> `~/.local/opt/crispasr/v0.8.57-vulkan/crispasr`. The Vulkan build links
  Homebrew `vulkan-loader`, `lame` and `opus` by absolute `/usr/local/opt/...` paths and finds the MoltenVK ICD in
  `/usr/local/etc/vulkan/icd.d/` without environment variables. Vulkan device 0 is the Radeon Pro 5600M, 1 the
  Intel UHD 630. Flags and stage order live in `scripts/transcribe.sh` only; do not copy them elsewhere.
- Environment variables (the old `WHISPER_*` are gone): `CRISPASR_BIN`, `CRISPASR_VK_BIN` (defaults above),
  `CRISPASR_MODEL` (`~/.local/share/models/cohere-transcribe-2/cohere-transcribe-2-q8_0.gguf`), `VAD_MODEL`
  (`~/.cache/crispasr/ggml-silero-v6.3.0.bin`), `CRISPASR_THREADS` (8), `MAX_SECONDS` (5400), `OUT_DIR`,
  `WORK_DIR`, `PORT`. `nice` was removed: fewer threads only make a run slower and do not lower the CPU time.
- The VAD model is pinned with `-vm`; without it crispasr downloads Silero v6.3 into `~/.cache/crispasr` on first
  use. `--require-vad` makes a VAD model that fails to load exit with status 30; without it a missing or corrupt
  model reports 0 segments with status 0, which looks like silence.
- Fallback decision, two stages. `crispasr-vk` exits non-zero: re-run the job once on `crispasr`. It exits 0 but
  stderr has no line starting `crispasr_init_gpu_backend: using preferred GPU backend: Vulkan` (device 0 prints
  `Vulkan0`): it ran on the CPU by itself
  (seen with an invalid `--device` and with no Vulkan ICD, both exit 0 and about 2x slower); keep the result and
  report `cpu-fallback`. Never re-run after a cancel, after exit 3 (too long) or for bad input.
- Markers on the script's stderr: `stage: convert|vad|asr|srt` and `engine: gpu|cpu-fallback`. Progress line:
  `crispasr: progress =  33% (1/3 slices)`, one per VAD slice, none when there is a single slice. The engine's
  stdout is the transcript and is discarded; the transcript did not appear on stderr in any run.
- No speech: VAD exports 0 slices and the transcription then exits 0 without writing JSON. The script skips it and
  writes a 0-byte `out.srt`; `ojf2srt.ts` prints nothing when there are no cues.
- `transcribe.sh` exit status: 0 ok, 3 too long (`limit of N seconds`), 1 anything else (a status 3 from the engine
  is mapped to 1).
- Process control: the script leads its own process group under `caffeinate -i`. Cancel sends SIGTERM to the group,
  SIGKILL after 5 s, and waits until the group is empty. A stdin watchdog (`KILL_ON_STDIN_EOF`) stops the group
  when the server dies, SIGKILL included. Verified with the real engine: cancel, server SIGTERM and SIGKILL leave
  nothing behind, VRAM is free again within about 1.2 s, and the next GPU job runs normally.
- Performance on the Intel MacBook Pro (thermally limited): the 2-minute clip takes about 10 s on the GPU and
  23 s on the CPU; a 54-minute recording took 5 to 12.5 minutes on the GPU (a 2.5x spread between identical runs)
  and about 12 minutes on the CPU. No ETA is shown for that reason, and other work on the Mac slows down during a run.
- Metal is never used: a whisper.cpp Metal build crashed the whole Mac.
- Non-goals that still apply: auth, a database, several users, video input, splitting audio over 90 minutes,
  `.txt` or `.vtt` output, language or thread-count UI, upload progress, ETA, launchd, public exposure of the app,
  a replacement table for names.
