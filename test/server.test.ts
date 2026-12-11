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
  expect(count(uploaded, "<li ")).toBe(2);
  expect(uploaded).toContain('hx-trigger="every 2s"');
  await waitFor(async () => count(await server.list(), 'class="done"') === 2);
  const done = await server.list();
  expect(done).not.toContain("hx-trigger");
  expect(done).toMatch(/download="\d{8}-\d{6}-\d{4}_会議\.srt"/);
  const links = [...done.matchAll(/href="(\/jobs\/[^"]+\/srt)" target="_blank"/g)].map((match) => match[1]);
  expect(new Set(links).size).toBe(2);

  const srt = await fetch(server.url + links[0]);
  expect(srt.status).toBe(200);
  expect(srt.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect(srt.headers.get("x-content-type-options")).toBe("nosniff");
  expect(await srt.text()).toContain("こんにちは");
});

test("a running job shows its stage, and a finished one shows the engine that did the work", async () => {
  const server = await start({ FAKE_SLEEP: "1" });
  await server.upload([[audio, "a.wav"]]);

  await waitFor(async () => /class="current"[^>]*>認識</.test(await server.list()));
  expect(await server.list()).toMatch(/変換<\/span><span>VAD<\/span><span class="current" aria-current="step">認識<\/span><span>字幕/);
  await waitFor(async () => (await server.list()).includes('class="done"'));
  expect(await server.list()).toContain(">GPU</span>");
});

test.each([["fail"], ["silent-cpu"]])("a job that ran on the CPU instead of the GPU says so (%s)", async (mode) => {
  const server = await start({ FAKE_GPU: mode });
  await server.upload([[audio, "a.wav"]]);

  await waitFor(async () => (await server.list()).includes('class="done"'));

  expect(await server.list()).toContain("CPU（フォールバック）");
});

test("markup in a file name is shown as text, before and after a restart", async () => {
  const name = '<img src=x onerror="alert(1)">.wav';
  const first = await start();
  await first.upload([[audio, name]]);
  await waitFor(async () => (await first.list()).includes('class="done"'));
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
  await waitFor(async () => (await first.list()).includes('class="done"'));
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

test("a failed job shows the end of stderr", async () => {
  const server = await start({ FAKE_EXIT: "10" });
  await server.upload([[audio, "a.wav"]]);

  await waitFor(async () => (await server.list()).includes('class="failed"'));

  expect(await server.list()).toContain("error: crispasr exited with status 10</pre>");
});

test("only the running job asks for confirmation, and cancelling removes jobs", async () => {
  const server = await start({ FAKE_SLEEP: "30" });
  const list = await (await server.upload([[audio, "first.wav"], [audio, "second.wav"]])).text();
  await running(1);
  expect(count(list, ">キャンセル</button>")).toBe(2);
  expect(count(list, "hx-confirm=")).toBe(1);
  const [second, first] = [...list.matchAll(/hx-post="([^"]+\/cancel)"/g)].map((match) => match[1]!);

  expect(await (await server.post(second!)).text()).not.toContain("second.wav");
  const after = await (await server.post(first!)).text();

  expect(after).toContain("ジョブはありません");
  expect(after).not.toContain("hx-trigger");
  expect(isAlive((await engineRuns(box.env.FAKE_LOG))[0]!.pid)).toBe(false);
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
  ["/fonts/400.css", `${fontPackage}/400.css`, "text/css"],
  ["/fonts/700.css", `${fontPackage}/700.css`, "text/css"],
])("serves %s", async (path, file, type) => {
  const server = await start();

  const response = await fetch(server.url + path);

  expect(response.headers.get("content-type")).toStartWith(type);
  expect(await response.text()).toBe(await Bun.file(join(root, file)).text());
});

test("the page states the limits the server enforces", async () => {
  const defaults = await (await fetch(`${(await start()).url}/`)).text();
  const custom = await (await fetch(`${(await start({ MAX_SECONDS: "120" })).url}/`)).text();

  expect(defaults).toContain("<title>mojiokoshi</title>");
  expect(defaults).toContain("最大90分 / 1GiB");
  expect(custom).toContain("最大2分 / 1GiB");
  expect(defaults).not.toContain("{{");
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
