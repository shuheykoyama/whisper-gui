import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { esc, html } from "./html.ts";
import { createQueue, type Engine, type Job, type JobState, type Stage } from "./jobs.ts";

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

const labels: Record<JobState, string> = {
  queued: "待機中",
  running: "実行中",
  done: "完了",
  failed: "失敗",
};

const stages: [Stage, string][] = [["convert", "変換"], ["vad", "VAD"], ["asr", "認識"], ["srt", "字幕"]];
const engines: Record<Engine, string> = { gpu: "GPU", "cpu-fallback": "CPU（フォールバック）" };

function elapsed(from: number, to: number) {
  const seconds = Math.floor((to - from) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function progress(percent: number | null) {
  // without a value the bar is shown as indeterminate
  if (percent === null) return html`<progress aria-label="進捗"></progress>`;
  return html`<progress aria-label="進捗" max="100" value="${percent}"></progress> <span>${percent}%</span>`;
}

function jobItem(job: Job) {
  const path = `/jobs/${encodeURIComponent(job.id)}`;
  const cancellable = job.state === "queued" || job.state === "running";
  return html`<li id="job-${job.id}" class="${job.state}">
<p><strong>${job.name}</strong> <span class="state">${labels[job.state]}</span>
${job.startedAt === null ? "" : html`<span>経過 ${elapsed(job.startedAt, job.endedAt ?? Date.now())}</span>`}
${job.engine === null ? "" : html`<span class="note">${engines[job.engine]}</span>`}
${job.silent ? html`<span class="note">音声なし</span>` : ""}</p>
${job.state === "running"
    ? html`<p class="stages">${stages.map(([stage, label]) =>
        html`<span${stage === job.stage ? html` class="current" aria-current="step"` : ""}>${label}</span>`)}</p>
<p>${progress(job.progress)}</p>`
    : ""}
${job.error.length === 0 ? "" : html`<pre>${job.error.join("\n")}</pre>`}
${job.srtPath === null ? "" : html`<p><a href="${path}/srt" target="_blank">表示</a>
<a href="${path}/srt" download="${basename(job.srtPath)}">ダウンロード</a></p>`}
${cancellable
    ? html`<button type="button" hx-post="${path}/cancel" hx-target="#jobs" hx-swap="outerMorph"${
        job.state === "running" ? html` hx-confirm="実行中の文字起こしをキャンセルしますか？"` : ""
      }>キャンセル</button>`
    : ""}
</li>`;
}

// leaving these attributes out of a response is what stops the polling
const polling = html` hx-get="/jobs" hx-trigger="every 2s" hx-swap="outerMorph"`;

function jobList(notice = "") {
  const jobs = queue.list();
  const active = jobs.some((job) => job.state === "queued" || job.state === "running");
  return html`<div id="jobs"${active ? polling : ""}>
${notice ? html`<p role="alert">${notice}</p>` : ""}
${jobs.length === 0 ? html`<p>ジョブはありません。</p>` : html`<ul>${jobs.map(jobItem)}</ul>`}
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
    return fragment(jobList("アップロードを読み取れませんでした。"), 400);
  }
  // a file input with nothing selected still sends one empty, nameless part
  const files = form.getAll("file").filter((value) => typeof value !== "string")
    .filter((file) => file.size > 0 || file.name);
  if (files.length === 0) return fragment(jobList("ファイルが選択されていません。"), 400);
  for (const file of files) await queue.add(file, file.name ?? "");
  return fragment(jobList());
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
    if (route === "GET /jobs") return fragment(jobList());
    if (route === "POST /jobs") {
      server.timeout(request, uploadIdleSeconds);
      return upload(request);
    }

    const [, segment, action] = /^\/jobs\/([^/]+)\/(cancel|srt)$/.exec(pathname) ?? [];
    const id = segment === undefined ? null : decode(segment);
    if (id !== null && request.method === "POST" && action === "cancel") {
      await queue.cancel(id);
      return fragment(jobList());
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
