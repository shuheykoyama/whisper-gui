import { afterEach, beforeEach, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { ffmpeg, isAlive, root, sandbox, silence, waitFor, engineRuns } from "./helpers.ts";
import { startServer } from "./server-process.ts";

let box: Awaited<ReturnType<typeof sandbox>>;
let audio: Blob;
let servers: Awaited<ReturnType<typeof startServer>>[] = [];

beforeEach(async () => {
  box = await sandbox();
  const path = join(box.dir, "a.wav");
  ffmpeg(silence(1), path);
  audio = Bun.file(path);
});
afterEach(async () => {
  await Promise.all(servers.map((server) => server.stop()));
  servers = [];
  box.cleanup();
});

async function start(env: Record<string, string> = {}) {
  const server = await startServer({ ...box.env, ...env });
  servers.push(server);
  return server;
}

const count = (text: string, part: string) => text.split(part).length - 1;
/** The hx-post paths of one kind in a job list, in page order. */
const posts = (list: string, kind: string) =>
  [...list.matchAll(new RegExp(`hx-post="([^"]+/${kind})"`, "g"))].map((match) => match[1]!);
const done = (server: { list: () => Promise<string> }, jobs = 1) =>
  waitFor(async () => count(await server.list(), 'data-state="done"') === jobs);
const running = (runs: number) => waitFor(async () => (await engineRuns(box.env.FAKE_LOG)).length === runs);

test("an empty list does not poll", async () => {
  const server = await start();
  const response = await fetch(`${server.url}/jobs`);

  expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
  const body = await response.text();
  expect(body).toContain('<div id="jobs">');
  expect(body).not.toContain("hx-trigger");
});

test("uploads are transcribed, polled until finished, and served as plain text", async () => {
  const server = await start({ FAKE_SLEEP: "0.3", FAKE_SRT: "こんにちは" });

  const response = await server.upload([[audio, "会議.wav"], [audio, "会議.wav"]]);
  const uploaded = await response.text();

  expect(response.status).toBe(200);
  expect(count(uploaded, 'data-state="')).toBe(2);
  expect(uploaded).toContain('hx-trigger="every 2s"');
  await done(server, 2);
  const finished = await server.list();
  expect(finished).not.toContain("hx-trigger");
  expect(finished).toMatch(/download="\d{8}-\d{6}-\d{4}_会議\.srt"/);
  const links = [...finished.matchAll(/href="(\/jobs\/[^"]+\/srt)" download=/g)].map((match) => match[1]);
  expect(new Set(links).size).toBe(2);

  const srt = await fetch(server.url + links[0]);
  expect(srt.status).toBe(200);
  expect(srt.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect(srt.headers.get("x-content-type-options")).toBe("nosniff");
  expect(await srt.text()).toContain("こんにちは");
});

test("the list has a section per state, only for states that have jobs, and queued jobs in running order", async () => {
  const server = await start({ FAKE_SLEEP: "30" });
  expect(await server.list()).not.toContain("<h2>");
  await server.upload([[audio, "first.wav"], [audio, "second.wav"], [audio, "third.wav"]]);
  await running(1);

  const list = await server.list();

  expect(list).toContain("<h2>実行中</h2>");
  expect(list).toContain("<h2>待機中</h2>");
  expect(list).not.toContain("<h2>完了</h2>");
  expect(list.indexOf("first.wav")).toBeLessThan(list.indexOf("second.wav"));
  expect(list.indexOf("second.wav")).toBeLessThan(list.indexOf("third.wav"));
});

test("a running job shows one overall progress bar with the elapsed time, and the engine once it is known", async () => {
  const server = await start({ FAKE_SLEEP: "2" });
  await server.upload([[audio, "a.wav"]]);

  await waitFor(async () => (await server.list()).includes("Cohere Transcribe 2（GPU）で音声認識しています…"));

  const list = await server.list();
  expect(list).toMatch(/role="progressbar" aria-label="全体の進捗" aria-valuenow="\d+" aria-valuemin="0" aria-valuemax="100"/);
  expect(list).toMatch(/<div class="progress-label">\d+%（\d+:\d\d）<\/div>/);
  expect(list).toContain('class="spinner" aria-hidden="true"');
});

test("the stage list stays open across polls until it is toggled shut", async () => {
  const server = await start({ FAKE_SLEEP: "3" });
  await server.upload([[audio, "a.wav"]]);
  await waitFor(async () => (await server.list()).includes("（GPU）で音声認識しています…"));
  expect(await server.list()).not.toContain('class="stage-list"');

  const opened = await (await server.post(posts(await server.list(), "toggle/stages")[0]!)).text();
  await Bun.sleep(300);
  const polled = await server.list();

  for (const list of [opened, polled]) {
    expect(list).toContain('class="stage-toggle" aria-expanded="true"');
    expect(list).toContain("音声の 16 kHz モノラル WAV への変換完了！");
    expect(list).toContain("VAD（Silero）による発話区間の検出完了！");
    // the summary and the list both end with the running stage
    expect(count(list, "Cohere Transcribe 2（GPU）で音声認識しています…")).toBe(2);
  }
  const closed = await (await server.post(posts(polled, "toggle/stages")[0]!)).text();
  expect(closed).not.toContain('class="stage-list"');
});

test("a finished job offers 開く, ログを見る and 保存, and opens its SRT inside the page", async () => {
  const server = await start({ FAKE_SRT: "こんにちは" });
  await server.upload([[audio, "a.wav"]]);
  await done(server);

  const list = await server.list();
  for (const label of ["開く", "ログを見る"]) expect(list).toContain(`>${label}</button>`);
  expect(list).toMatch(/<a class="link" href="[^"]+\/srt" download="[^"]+\.srt">保存<\/a>/);
  expect(list).toContain('<span class="badge badge-ok">成功</span>');
  expect(list).not.toContain('class="srt"');

  const opened = await (await server.post(posts(list, "toggle/srt")[0]!)).text();
  // the arrow of the time line is text, so it is escaped like all text
  expect(opened).toContain('<pre class="srt">1\n00:00:00,000 --&gt; 00:00:01,000\nこんにちは');
  expect(opened).toContain(">閉じる</button>");
  expect(await server.list()).toContain('class="srt"');
  const closed = await (await server.post(posts(opened, "toggle/srt")[0]!)).text();
  expect(closed).not.toContain('class="srt"');
});

test("the SRT view and the log escape markup in the transcript, the error and the name", async () => {
  const hostile = "<script>alert(1)</script>";
  const server = await start({ FAKE_SRT: hostile });
  await server.upload([[audio, "<img src=x onerror=1>.wav"]]);
  await done(server);
  const finished = await server.list();
  await server.post(posts(finished, "toggle/srt")[0]!);

  const withSrt = await server.list();
  expect(withSrt).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(withSrt).toContain("&lt;img src=x onerror=1&gt;.wav");
  for (const body of [finished, withSrt]) {
    expect(body).not.toContain("<script");
    expect(body).not.toContain("<img");
  }

  const failing = await start({ FAKE_EXIT: "10", FAKE_ERROR: "<b onclick=1>boom</b>" });
  await failing.upload([[audio, "a.wav"]]);
  await waitFor(async () => (await failing.list()).includes('data-state="failed"'));
  const log = await (await failing.post(posts(await failing.list(), "toggle/log")[0]!)).text();
  expect(log).toContain("&lt;b onclick=1&gt;boom&lt;/b&gt;");
  expect(log).not.toContain("<b onclick");
});

test("the log of a success says which engine did the work and where the time went", async () => {
  const server = await start();
  await server.upload([[audio, "a.wav"]]);
  await done(server);

  const log = await (await server.post(posts(await server.list(), "toggle/log")[0]!)).text();

  expect(log).toContain('<dl class="log">');
  expect(log).toContain("<dt>結果</dt><dd>成功</dd>");
  expect(log).toContain("<dt>実行系</dt><dd>GPU</dd>");
  expect(log).toMatch(/<dt>処理時間<\/dt><dd>合計 \d+:\d\d<\/dd>/);
  expect(log).toMatch(/<dt><\/dt><dd>変換 \d+:\d\d \/ VAD \d+:\d\d \/ 音声認識 \d+:\d\d \/ 字幕作成 \d+:\d\d<\/dd>/);
  expect(log).toContain(">ログを閉じる</button>");
});

test.each([
  ["fail", "GPU での実行が失敗したため、CPU で再実行しました"],
  ["silent-cpu", "GPU を使えなかったため、CPU で処理しました"],
])("the log of a job that ran on the CPU gives the reason (%s)", async (mode, reason) => {
  const server = await start({ FAKE_GPU: mode });
  await server.upload([[audio, "a.wav"]]);
  await done(server);

  const log = await (await server.post(posts(await server.list(), "toggle/log")[0]!)).text();

  expect(log).toContain("<dt>実行系</dt><dd>CPU（フォールバック）</dd>");
  expect(log).toContain(`<dt></dt><dd>${reason}</dd>`);
});

test("a failed job has a 失敗 badge and only the log button, and its log names the stage", async () => {
  const server = await start({ FAKE_EXIT: "10" });
  await server.upload([[audio, "a.wav"]]);
  await waitFor(async () => (await server.list()).includes('data-state="failed"'));

  const list = await server.list();
  expect(list).toContain('<span class="badge badge-fail">失敗</span>');
  expect(list).toContain(">ログを見る</button>");
  expect(list).not.toContain(">開く</button>");
  expect(list).not.toContain(">保存</a>");

  const log = await (await server.post(posts(list, "toggle/log")[0]!)).text();
  expect(log).toContain("<dt>失敗した段階</dt><dd>音声認識</dd>");
  expect(log).toContain("error: crispasr exited with status 10</dd>");
});

test("only the running job asks for confirmation, and cancelling removes jobs", async () => {
  const server = await start({ FAKE_SLEEP: "30" });
  const list = await (await server.upload([[audio, "first.wav"], [audio, "second.wav"]])).text();
  await running(1);
  const current = await server.list();
  expect(count(current, ">キャンセル</button>")).toBe(2);
  expect(count(current, "hx-confirm=")).toBe(1);
  const [first, second] = posts(current, "cancel");
  expect(list).toContain("first.wav");

  expect(await (await server.post(second!)).text()).not.toContain("second.wav");
  const after = await (await server.post(first!)).text();

  expect(after).toContain("ジョブはありません");
  expect(after).not.toContain("hx-trigger");
  expect(isAlive((await engineRuns(box.env.FAKE_LOG))[0]!.pid)).toBe(false);
});

test("markup in a file name is shown as text, before and after a restart", async () => {
  const name = '<img src=x onerror="alert(1)">.wav';
  const first = await start();
  await first.upload([[audio, name]]);
  await waitFor(async () => (await first.list()).includes('data-state="done"'));
  const live = await first.list();
  await first.stop();

  const restored = await (await start()).list();

  for (const body of [live, restored]) {
    expect(body).toContain("&lt;img src=x");
    expect(body).not.toContain("<img");
  }
});

test("a silent result is marked, served empty, and still marked after a restart", async () => {
  const first = await start({ FAKE_SRT: "empty" });
  await first.upload([[audio, "quiet.wav"]]);
  await waitFor(async () => (await first.list()).includes('data-state="done"'));
  expect(await first.list()).toContain("音声なし");
  await first.stop();

  const second = await start();
  const restored = await second.list();

  expect(restored).toContain("quiet");
  expect(restored).toContain("音声なし");
  const link = /href="(\/jobs\/[^"]+\/srt)"/.exec(restored)![1];
  const srt = await fetch(second.url + link);
  expect([srt.status, await srt.text()]).toEqual([200, ""]);
});

test("a restored file with an unusual name can be opened", async () => {
  await Bun.write(join(box.env.OUT_DIR, "my 100% #1?.srt"), "1\n");
  const server = await start();
  const link = /href="(\/jobs\/[^"]+\/srt)"/.exec(await server.list())![1];

  expect(await (await fetch(server.url + link)).text()).toBe("1\n");
});

test("a request without a file is a 400 that keeps the list", async () => {
  const server = await start();
  const headers = { origin: server.url };

  const nothing = await server.upload([[new Blob([]), ""]]);
  const notForm = await fetch(`${server.url}/jobs`, { method: "POST", headers, body: "x" });

  for (const response of [nothing, notForm]) {
    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).toContain('<div id="jobs">');
    expect(body).toContain('role="alert"');
  }
});

test("POST needs this server's own Origin", async () => {
  const server = await start();
  const post = (headers: Record<string, string>) => {
    const form = new FormData();
    form.append("file", audio, "a.wav");
    return fetch(`${server.url}/jobs`, { method: "POST", headers, body: form });
  };

  for (const headers of [
    {},
    { origin: "null" },
    { origin: "http://evil.example" },
    { origin: `https://127.0.0.1:${server.port}` },
    { origin: `http://127.0.0.1:${server.port + 1}` },
  ] as Record<string, string>[]) {
    expect((await post(headers)).status).toBe(403);
  }
  expect((await fetch(`${server.url}/jobs/x/cancel`, { method: "POST" })).status).toBe(403);
  expect(await server.list()).toContain("ジョブはありません");
  const localhost = `localhost:${server.port}`;
  expect((await post({ host: localhost, origin: `http://${localhost}` })).status).toBe(200);
});

test("other Host names and cross-origin reads are refused", async () => {
  const server = await start();
  const get = (headers: Record<string, string>) => fetch(`${server.url}/jobs`, { headers });

  expect((await get({ host: `evil.example:${server.port}` })).status).toBe(403);
  expect((await get({ origin: "http://evil.example" })).status).toBe(403);
  expect((await get({ host: `localhost:${server.port}` })).status).toBe(200);
});

test.each(["/", "/style.css", "/app.js", "/htmx.js", "/fonts/400.css"])(
  "the static route %s refuses another Host and another Origin",
  async (path) => {
    const server = await start();

    expect((await fetch(server.url + path, { headers: { host: `evil.example:${server.port}` } })).status).toBe(403);
    expect((await fetch(server.url + path, { headers: { origin: "http://evil.example" } })).status).toBe(403);
    expect((await fetch(server.url + path)).status).toBe(200);
  },
);

test("unknown routes and ids are 404 fragments", async () => {
  const server = await start();

  for (const path of ["/nope", "/jobs/x/srt", "/jobs/..%2F..%2Fetc%2Fpasswd/srt", "/jobs/%E0%A4%A/srt"]) {
    const response = await fetch(server.url + path);
    expect(response.status).toBe(404);
    expect(await response.text()).toContain('role="alert"');
  }
  expect((await server.post("/jobs/x/cancel")).status).toBe(200);
});

const fontPackage = "node_modules/@fontsource/line-seed-jp";

test.each([
  ["/style.css", "public/style.css", "text/css"],
  ["/htmx.js", "node_modules/htmx.org/dist/htmx.min.js", "text/javascript"],
  ["/app.js", "public/app.js", "text/javascript"],
  ["/fonts/400.css", `${fontPackage}/400.css`, "text/css"],
  ["/fonts/700.css", `${fontPackage}/700.css`, "text/css"],
])("serves %s", async (path, file, type) => {
  const server = await start();

  const response = await fetch(server.url + path);

  expect(response.headers.get("content-type")).toStartWith(type);
  expect(await response.text()).toBe(await Bun.file(join(root, file)).text());
});

test("a job restored from a file has an SRT view and a download but no log", async () => {
  await Bun.write(join(box.env.OUT_DIR, "20261201-000000-0001_打合せ.srt"), "1\nrestored text\n");
  const server = await start();

  const list = await server.list();

  expect(list).toContain("打合せ");
  expect(list).toContain(">開く</button>");
  expect(list).toContain(">保存</a>");
  expect(list).not.toContain("ログ");
  const opened = await (await server.post(posts(list, "toggle/srt")[0]!)).text();
  expect(opened).toContain("restored text");
});

test("only the latest 10 finished jobs are listed until もっと見る is pressed", async () => {
  for (let n = 1; n <= 12; n++) {
    await Bun.write(join(box.env.OUT_DIR, `20261201-0000${String(n).padStart(2, "0")}-0001_録音${n}.srt`), "1\n");
  }
  const server = await start();

  const first = await server.list();
  expect(count(first, 'data-state="done"')).toBe(10);
  expect(first.indexOf("録音12")).toBeLessThan(first.indexOf("録音3"));
  expect(first).not.toContain("録音2<");
  expect(first).toContain(">もっと見る</button>");

  const all = await (await server.post("/jobs/more")).text();
  expect(count(all, 'data-state="done"')).toBe(12);
  expect(all).toContain(">閉じる</button>");
  expect(all).not.toContain("もっと見る");

  expect(count(await (await server.post("/jobs/more")).text(), 'data-state="done"')).toBe(10);
});

test("a list of ten or fewer finished jobs has no もっと見る", async () => {
  await Bun.write(join(box.env.OUT_DIR, "20261201-000001-0001_一つ.srt"), "1\n");

  expect(await (await start()).list()).not.toContain("もっと見る");
});

test("the panel and list toggles are POST routes that follow the same Origin rule, and unknown targets do nothing", async () => {
  await Bun.write(join(box.env.OUT_DIR, "20261201-000001-0001_一つ.srt"), "1\n");
  const server = await start();
  const toggle = posts(await server.list(), "toggle/srt")[0]!;

  for (const path of [toggle, "/jobs/more"]) {
    expect((await fetch(server.url + path, { method: "POST" })).status).toBe(403);
    expect((await fetch(server.url + path, { headers: { origin: server.url } })).status).toBe(404);
  }
  expect((await server.post("/jobs/no-such-job/toggle/srt")).status).toBe(200);
  expect((await server.post("/jobs/no-such-job/toggle/other")).status).toBe(404);
  expect(await server.list()).not.toContain('class="srt"');
});

test("the page states the limits the server enforces", async () => {
  const defaults = await (await fetch(`${(await start()).url}/`)).text();
  const custom = await (await fetch(`${(await start({ MAX_SECONDS: "120" })).url}/`)).text();

  expect(defaults).toContain("<title>mojiokoshi</title>");
  expect(defaults).toContain("最大90分 / 1GiB");
  expect(custom).toContain("最大2分 / 1GiB");
  expect(defaults).not.toContain("{{");
});

test("the file input sits inside the button's label, so the rest of the drop zone does not open the dialog", async () => {
  const page = await (await fetch(`${(await start()).url}/`)).text();
  const zone = /<div class="zone">([\s\S]*?)<\/div>\s*<div class="picked">/.exec(page)![1]!;

  expect(zone).toMatch(/<label class="btn btn-file">ファイルを選ぶ<input [^>]*type="file"[^>]*><\/label>/);
  expect(count(zone, 'type="file"')).toBe(1);
  expect(zone.indexOf("音声ファイルをここに落とす")).toBeLessThan(zone.indexOf('type="file"'));
});

test("serves the font slices the stylesheet names, and nothing else of the package", async () => {
  const server = await start();
  const css = await (await fetch(`${server.url}/fonts/400.css`)).text();
  const slice = /url\(\.\/(files\/[a-z0-9-]+-400-normal\.woff2)\)/.exec(css)![1]!;

  const font = await fetch(`${server.url}/fonts/${slice}`);

  expect(font.headers.get("content-type")).toBe("font/woff2");
  expect(new TextDecoder().decode((await font.bytes()).slice(0, 4))).toBe("wOF2");
  for (const path of [
    "/fonts/300.css",
    "/fonts/package.json",
    "/fonts/files/line-seed-jp-0-400-normal.woff",
    "/fonts/files/line-seed-jp-0-300-normal.woff2",
    "/fonts/files/..%2f..%2fpackage.json",
    "/fonts/files/line-seed-jp-nope-400-normal.woff2",
    "/fonts/../../package.json",
  ]) {
    expect((await fetch(server.url + path)).status).toBe(404);
  }
});

test("listens on 127.0.0.1 only", async () => {
  const server = await start();

  const lsof = Bun.spawnSync(["lsof", "-nP", "-a", "-p", String(server.child.pid), "-iTCP", "-sTCP:LISTEN", "-Fn"]);

  const addresses = lsof.stdout.toString().split("\n").filter((line) => line.startsWith("n"));
  expect(addresses).toEqual([`n127.0.0.1:${server.port}`]);
});

test("refuses a body over 1 GiB", async () => {
  const server = await start();

  const status = await new Promise<string>((done, reject) => {
    const socket = connect(server.port, "127.0.0.1", () => {
      socket.write(
        `POST /jobs HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nOrigin: ${server.url}\r\n` +
          `Content-Type: multipart/form-data; boundary=x\r\nContent-Length: ${1024 ** 3 + 1}\r\n\r\n`,
      );
    });
    socket.once("data", (data) => {
      done(data.toString().split("\r\n")[0]!);
      socket.destroy();
    });
    socket.once("error", reject);
  });

  expect(status).toContain("413");
});

test("an upload that stalls longer than Bun's default idle timeout still succeeds", async () => {
  const server = await start();
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    async start(controller) {
      controller.enqueue(encoder.encode('--x\r\nContent-Disposition: form-data; name="file"; filename="slow.wav"\r\n\r\n'));
      await Bun.sleep(13_000);
      controller.enqueue(encoder.encode("data\r\n--x--\r\n"));
      controller.close();
    },
  });

  const response = await fetch(`${server.url}/jobs`, {
    method: "POST",
    headers: { origin: server.url, "content-type": "multipart/form-data; boundary=x" },
    body,
  });

  expect(response.status).toBe(200);
  expect(await response.text()).toContain("slow.wav");
}, 30_000);

test.each(["SIGINT", "SIGTERM", "SIGHUP", "SIGKILL"] as const)("%s leaves no child process", async (signal) => {
  const server = await start({ FAKE_SLEEP: "30" });
  await server.upload([[audio, "a.wav"]]);
  await running(1);
  const { pid } = (await engineRuns(box.env.FAKE_LOG))[0]!;

  await server.stop(signal);

  await waitFor(() => !isAlive(pid), 5000);
  // SIGKILL gives no chance to clean up; the next start removes the leftover
  if (signal !== "SIGKILL") expect(readdirSync(box.env.WORK_DIR)).toEqual([]);
});

test("a second instance on the same port exits without touching the first one's files", async () => {
  const first = await start({ FAKE_SLEEP: "30" });
  await first.upload([[audio, "a.wav"]]);
  await running(1);
  const before = readdirSync(box.env.WORK_DIR);

  await expect(start({ PORT: String(first.port) })).rejects.toThrow("exited before listening");

  expect(readdirSync(box.env.WORK_DIR)).toEqual(before);
});

test.each([
  ["PORT", "80a"],
  ["CRISPASR_THREADS", "0"],
  ["MAX_SECONDS", "-1"],
])("rejects %s=%s at startup", async (name, value) => {
  await expect(start({ [name]: value })).rejects.toThrow("exited before listening");
});
