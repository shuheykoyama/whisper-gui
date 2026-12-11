# mojiokoshi — design intent

Why the UI looks the way it does, and what must stay true when it changes.
Values (colors, sizes, spacing) are NOT written here: `public/style.css` is the single source of truth, so
this file cannot go stale against it. `mock.html` (same folder) is the approved picture from the design phase.
Keep this file under about 40 lines.

## Principles

- Dark only. Quiet, dense, readable. One accent color for the current action and for links.
- Local only: no CDN, no remote fonts or images at runtime.
- Plain HTML elements first (`<button>`, `<a>`, `<details>`, `<pre>`); CSS before JS.
- Never signal state by color alone: badges carry words (成功 / 失敗 / 音声なし); links are underlined.
- Failure is shown with the red badge and the log, not with a red card outline.
- Progress is honest: the bar only moves with real progress, with no decorative animation. The only motion is
  the stage spinner, which stops under `prefers-reduced-motion`.

## Decisions to keep

- Color tokens use Obsidian's CSS variable names (docs.obsidian.md, "CSS variables > Colors") where one exists.
  Obsidian does not say which element uses which token; that mapping is this project's own.
- Accent text on the dark card is about 4.0:1, below WCAG AA for body text. The user accepted it for short bold
  links and the current-stage label. Do not use the accent for running text.
- Link-style buttons (開く, ログを見る, 保存, もっと見る) make only their text clickable. Touch targets stay at
  least 44 px high.
- Font: LINE Seed JP (OFL), weights 400 and 700, bundled locally, with system Japanese fonts as fallback.
- Toggles use `aria-expanded`; the progress bar has `role="progressbar"` with `aria-valuenow` and a label;
  the decorative spinner is `aria-hidden`.

## When changing the UI

Change `style.css` and the templates, then compare with `mock.html` or a fresh screenshot. If the approved look
itself should change, update `mock.html` too and tell the user.
