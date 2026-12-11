import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { esc, html, type Html } from "./html.ts";
import { createQueue, stageOrder, type Job } from "./jobs.ts";
import { formatClock, logRows, stageLine } from "./labels.ts";

const root = resolve(import.meta.dir, "..");
// 90 minutes of 48 kHz stereo WAV is just over 10^9 bytes, so the limit is 1 GiB
const maxUploadBytes = 1024 ** 3;
const uploadIdleSeconds = 255; // the longest Bun allows

/** Reads an integer setting; an empty variable counts as unset, as in transcribe.sh. */
function integer(name: string, fallback: number, min: number) {
  const raw = process.env[name] || String(fallback);
  if (!/^(0|[1-9]\d*)$/.test(raw) || Number(raw) < min) {
    console.error(`${name} must be an integer of at least ${min}: ${raw}`);
    process.exit(1);
  }
  return Number(raw);
}

const port = integer("PORT", 8787, 0);
const threads = integer("CRISPASR_THREADS", 8, 1);
const maxSeconds = integer("MAX_SECONDS", 5400, 1);
const outDir = resolve(process.env.OUT_DIR || join(root, "output"));
const workDir = resolve(process.env.WORK_DIR || join(homedir(), ".cache", "mojiokoshi"));

const staticFiles = new Map([
  ["GET /style.css", "public/style.css"],
  ["GET /app.js", "public/app.js"],
  ["GET /htmx.js", "node_modules/htmx.org/dist/htmx.min.js"],
]);

// the limits in the page come from the same constants the server enforces
const limits = `最大${Math.round(maxSeconds / 60)}分 / ${maxUploadBytes / 1024 ** 3}GiB`;
const indexPage = (await Bun.file(join(root, "public", "index.html")).text()).replace("{{limits}}", () => esc(limits));

// LINE Seed JP: its two stylesheets and their woff2 slices, and nothing else of the package
const fontRoute = /^\/fonts\/((?:400|700)\.css|files\/line-seed-jp-[a-z0-9-]+-(?:400|700)-normal\.woff2)$/;
const fontDir = join(root, "node_modules", "@fontsource", "line-seed-jp");

const queue = createQueue({
  outDir,
  workDir,
  script: join(root, "scripts", "transcribe.sh"),
  env: process.env,
});

type Panel = "stages" | "srt" | "log";
const finishedShown = 10;

// Which panels are open per job, and whether the whole finished list is shown. The page only renders
// what the server says, so a poll cannot close what the user opened. Lost on restart.
const openPanels = new Map<string, Set<Panel>>();
let showAll = false;

const isOpen = (job: Job, panel: Panel) => openPanels.get(job.id)?.has(panel) ?? false;

function toggle(id: string, panel: Panel) {
  if (!queue.get(id)) return; // no state for ids that do not exist
  const open = openPanels.get(id) ?? new Set<Panel>();
  if (!open.delete(panel)) open.add(panel);
  openPanels.set(id, open);
}

const jobPath = (job: Job) => `/jobs/${encodeURIComponent(job.id)}`;
const post = (path: string) => html`hx-post="${path}" hx-target="#jobs" hx-swap="outerMorph"`;

function toggleButton(job: Job, panel: Panel, closedLabel: string, openLabel: string) {
  const open = isOpen(job, panel);
  return html`<button type="button" class="link" aria-expanded="${String(open)}" ${post(`${jobPath(job)}/toggle/${panel}`)}>${
    open ? openLabel : closedLabel
  }</button>`;
}

const cancelButton = (job: Job) =>
  html`<button type="button" class="btn" ${post(`${jobPath(job)}/cancel`)}${
    job.state === "running" ? html` hx-confirm="実行中の文字起こしをキャンセルしますか？"` : ""
  }>キャンセル</button>`;

function runningCard(job: Job) {
  const current = job.stage ?? "convert";
  const finished = stageOrder.slice(0, stageOrder.indexOf(current));
  const open = isOpen(job, "stages");
  const percent = Math.floor(job.overall);
  const elapsed = Date.now() - (job.startedAt ?? Date.now());
  return html`<div class="card card-running" id="job-${job.id}" data-state="running">
<div class="card-name">${job.name}</div>
<div class="stages">
<button type="button" class="stage-toggle" aria-expanded="${String(open)}" ${post(`${jobPath(job)}/toggle/stages`)}><span class="spinner" aria-hidden="true"></span>${stageLine(current, "running", job.engine)}</button>
${open
    ? html`<div class="stage-list">${[
        ...finished.map((stage) => html`<div>${stageLine(stage, "done", job.engine)}</div>`),
        html`<div>${stageLine(current, "running", job.engine)}</div>`,
      ]}</div>`
    : ""}
</div>
<div class="progress">
<div class="bar" role="progressbar" aria-label="全体の進捗" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100"><div class="bar-fill" style="width: ${percent}%"></div></div>
<div class="progress-label">${percent}%（${formatClock(elapsed)}）</div>
${cancelButton(job)}
</div>
</div>`;
}

const queuedCard = (job: Job) =>
  html`<div class="card card-queued" id="job-${job.id}" data-state="queued">
<div class="card-name">${job.name}</div>
${cancelButton(job)}
</div>`;

async function finishedCard(job: Job) {
  const srtPath = job.srtPath;
  // a job restored from a file has no log; a failed one always has its error to show
  const hasLog = job.startedAt !== null || job.state === "failed";
  const showSrt = srtPath !== null && isOpen(job, "srt");
  const text = showSrt ? await Bun.file(srtPath).text().catch(() => "") : "";
  return html`<div class="card" id="job-${job.id}" data-state="${job.state}">
<div class="card-head">
<div class="card-title">
<div class="card-name">${job.name}</div>
${job.state === "failed" ? html`<span class="badge badge-fail">失敗</span>` : html`<span class="badge badge-ok">成功</span>`}
${job.silent ? html`<span class="badge badge-muted">音声なし</span>` : ""}
</div>
<div class="card-actions">
${srtPath === null ? "" : toggleButton(job, "srt", "開く", "閉じる")}
${hasLog ? toggleButton(job, "log", "ログを見る", "ログを閉じる") : ""}
${srtPath === null ? "" : html`<a class="link" href="${jobPath(job)}/srt" download="${basename(srtPath)}">保存</a>`}
</div>
</div>
${showSrt ? html`<pre class="srt">${text}</pre>` : ""}
${hasLog && isOpen(job, "log")
    ? html`<dl class="log">${logRows(job).map(([label, value]) => html`<dt>${label}</dt><dd>${value}</dd>`)}</dl>`
    : ""}
</div>`;
}

// leaving these attributes out of a response is what stops the polling
const polling = html` hx-get="/jobs" hx-trigger="every 2s" hx-swap="outerMorph"`;

// The ids matter: morph pairs elements without one by position, and would move every card of the
// finished section into the new first section whenever a running or queued section appears.
const section = (id: string, title: string, cards: Html[], footer: Html | "" = "") =>
  cards.length === 0 ? "" : html`<section class="section" id="jobs-${id}">
<h2>${title}</h2>
${cards}${footer}
</section>`;

async function jobList(notice = "") {
  const jobs = queue.list(); // newest first
  const active = jobs.some((job) => job.state === "queued" || job.state === "running");
  const finished = jobs.filter((job) => job.state === "done" || job.state === "failed");
  const more = finished.length > finishedShown
    ? html`<button type="button" class="link more" aria-expanded="${String(showAll)}" ${post("/jobs/more")}>${showAll ? "閉じる" : "もっと見る"}</button>`
    : "";
  return html`<div id="jobs"${active ? polling : ""}>
${notice ? html`<p role="alert">${notice}</p>` : ""}
${jobs.length === 0 ? html`<p>ジョブはありません。</p>` : ""}
${section("running", "実行中", jobs.filter((job) => job.state === "running").map(runningCard))}
${section("queued", "待機中", jobs.filter((job) => job.state === "queued").reverse().map(queuedCard))}
${section("finished", "完了", await Promise.all((showAll ? finished : finished.slice(0, finishedShown)).map(finishedCard)), more)}
</div>`;
}

/** htmx swaps error responses too, so every response is a fragment. */
function fragment(markup: ReturnType<typeof html>, status = 200) {
  return new Response(markup.toString(), {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

const notFound = () => fragment(html`<p role="alert">見つかりません。</p>`, 404);

/** Rejects other host names (DNS rebinding) and requests sent by other sites. */
function isLocal(request: Request, serverPort: number) {
  const allowed = ["127.0.0.1", "localhost"].map((name) => new URL(`http://${name}:${serverPort}`));
  if (!allowed.some((url) => url.host === request.headers.get("host"))) return false;
  const origin = request.headers.get("origin");
  // browsers omit Origin on same-origin GET, but always send it with a POST
  if (origin === null) return request.method === "GET" || request.method === "HEAD";
  return allowed.some((url) => url.origin === origin);
}

async function upload(request: Request) {
  let form;
  try {
    form = await request.formData();
  } catch {
    return fragment(await jobList("アップロードを読み取れませんでした。"), 400);
  }
  // a file input with nothing selected still sends one empty, nameless part
  const files = form.getAll("file").filter((value) => typeof value !== "string")
    .filter((file) => file.size > 0 || file.name);
  if (files.length === 0) return fragment(await jobList("ファイルが選択されていません。"), 400);
  for (const file of files) await queue.add(file, file.name ?? "");
  return fragment(await jobList());
}

async function srt(id: string) {
  const path = queue.get(id)?.srtPath;
  if (!path || !(await Bun.file(path).exists())) return notFound();
  // sent as bytes: Bun answers 204 for an empty file passed as a Blob
  return new Response(await Bun.file(path).bytes(), {
    headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" },
  });
}

function decode(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  maxRequestBodySize: maxUploadBytes,
  development: false,
  // Bun 1.4.5 lets a second process share the port when development is false
  reusePort: false,
  async fetch(request, server) {
    if (!isLocal(request, server.port!)) {
      return fragment(html`<p role="alert">このアドレスからの要求は受け付けません。</p>`, 403);
    }
    const { pathname } = new URL(request.url);
    const route = `${request.method} ${pathname}`;

    const file = staticFiles.get(route);
    if (file) return new Response(Bun.file(join(root, file)));
    if (route === "GET /") return new Response(indexPage, { headers: { "content-type": "text/html; charset=utf-8" } });
    const font = request.method === "GET" ? fontRoute.exec(pathname) : null;
    if (font && (await Bun.file(join(fontDir, font[1]!)).exists())) return new Response(Bun.file(join(fontDir, font[1]!)));
    if (route === "GET /jobs") return fragment(await jobList());
    if (route === "POST /jobs/more") {
      showAll = !showAll;
      return fragment(await jobList());
    }
    if (route === "POST /jobs") {
      server.timeout(request, uploadIdleSeconds);
      return upload(request);
    }

    const [, segment, action] = /^\/jobs\/([^/]+)\/(cancel|srt|toggle\/(?:stages|srt|log))$/.exec(pathname) ?? [];
    const id = segment === undefined ? null : decode(segment);
    if (id !== null && request.method === "POST" && action === "cancel") {
      await queue.cancel(id);
      openPanels.delete(id);
      return fragment(await jobList());
    }
    if (id !== null && request.method === "POST" && action?.startsWith("toggle/")) {
      toggle(id, action.slice("toggle/".length) as Panel);
      return fragment(await jobList());
    }
    if (id !== null && request.method === "GET" && action === "srt") return srt(id);
    return notFound();
  },
  error(error) {
    console.error(error);
    // keeps polling, so the list comes back once the cause has passed
    return fragment(html`<div id="jobs"${polling}><p role="alert">サーバーでエラーが発生しました。</p></div>`, 500);
  },
});

// only after the port is ours: a second instance must not clean up under the first.
// Synchronous, so no request is handled before the list is restored.
queue.recover();

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, async () => {
    await server.stop(true);
    await queue.shutdown();
    process.exit(0);
  });
}

console.log(`mojiokoshi: http://127.0.0.1:${server.port}/`);
console.log(`  OUT_DIR=${outDir}\n  WORK_DIR=${workDir}`);
console.log(`  CRISPASR_THREADS=${threads}\n  MAX_SECONDS=${maxSeconds}`);
for (const name of ["CRISPASR_BIN", "CRISPASR_VK_BIN", "CRISPASR_MODEL", "VAD_MODEL"]) {
  if (process.env[name]) console.log(`  ${name}=${process.env[name]}`);
}
