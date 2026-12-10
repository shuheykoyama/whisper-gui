// Runs the real ffmpeg, crispasr and crispasr-vk (Vulkan GPU). Skipped unless E2E=1
// (`bun run test:e2e`): it needs the CrispASR installation and the model, and takes minutes.
// The 2-minute test audio is the start of the benchmark recording, cut to a temporary file.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ffmpeg, root, sandbox, waitFor } from "./helpers.ts";
import { startServer } from "./server-process.ts";

const recording = join(root, "bench", "audio", "clip5.wav");
const minutes = 60_000;

type Process = { pid: number; pgid: number; name: string };

function processes(): Process[] {
  const ps = Bun.spawnSync(["ps", "-axo", "pid=,pgid=,comm="]).stdout.toString();
  return ps.trim().split("\n").map((line) => {
    const [pid, pgid, ...command] = line.trim().split(/\s+/);
    return { pid: Number(pid), pgid: Number(pgid), name: command.join(" ").split("/").at(-1)! };
  });
}

const engineRunning = () => processes().some((p) => p.name === "crispasr" || p.name === "crispasr-vk");
const survivors = (pgid: number) => processes().filter((p) => p.pgid === pgid);

describe.skipIf(process.env.E2E !== "1" || !existsSync(recording))("with the real engine", () => {
  let box: Awaited<ReturnType<typeof sandbox>>;
  let sample: Blob;
  let servers: Awaited<ReturnType<typeof startServer>>[] = [];

  beforeEach(async () => {
    // two engines must never run at once
    if (engineRunning()) throw new Error("crispasr is already running");
    box = await sandbox();
    const path = join(box.dir, "sample.wav");
    ffmpeg(["-t", "120", "-i", recording, "-c:a", "pcm_s16le"], path);
    sample = Bun.file(path);
  });
  afterEach(async () => {
    await Promise.all(servers.map((server) => server.stop()));
    servers = [];
    box.cleanup();
  });

  /** A server with the real engine; only the directories (and `env`) differ from a normal start. */
  async function start(env: Record<string, string> = {}) {
    const server = await startServer({ OUT_DIR: box.env.OUT_DIR, WORK_DIR: box.env.WORK_DIR, ...env });
    servers.push(server);
    return server;
  }

  const finished = (server: Awaited<ReturnType<typeof startServer>>) =>
    waitFor(async () => /class="(done|failed)"/.test(await server.list()), 10 * minutes);

  /** The job's process group, once `crispasr-vk` is running in it and a percentage has been reported. */
  async function computing(server: Awaited<ReturnType<typeof startServer>>) {
    await server.upload([[sample, "sample.wav"]]);
    await waitFor(async () => /<progress[^>]*value="/.test(await server.list()), 2 * minutes);
    // the script is the server's direct child and leads its own process group
    const leaders = Bun.spawnSync(["pgrep", "-P", String(server.child.pid)]).stdout.toString().split("\n").map(Number);
    const group = processes().filter((p) => leaders.includes(p.pgid));
    expect(group.map((p) => p.name)).toContain("crispasr-vk");
    expect(group.map((p) => p.name)).toContain("caffeinate");
    return group[0]!.pgid;
  }

  test("the GPU turns the sample into an SRT that stays within the audio", async () => {
    const server = await start();
    await server.upload([[sample, "sample.wav"]]);

    await finished(server);

    const list = await server.list();
    expect(list).toContain('class="done"');
    expect(list).toContain(">GPU</span>");
    const link = /href="(\/jobs\/[^"]+\/srt)"/.exec(list)![1];
    const srt = await (await fetch(server.url + link)).text();
    const ends = [...srt.matchAll(/--> (\d+):(\d+):(\d+),(\d+)/g)].map(
      ([, h, m, s, ms]) => Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000,
    );
    expect(ends.length).toBeGreaterThan(5);
    expect(Math.max(...ends)).toBeLessThanOrEqual(120);
    console.log(`last SRT time ${Math.max(...ends)} s of 120 s, ${ends.length} cues`);
    expect(readdirSync(box.env.OUT_DIR)).toHaveLength(1);
    expect(readdirSync(box.env.WORK_DIR)).toEqual([]);
  }, 11 * minutes);

  test("without a Vulkan driver crispasr-vk still exits 0 on the CPU, and the job says so", async () => {
    const server = await start({ VK_DRIVER_FILES: "/nonexistent", VK_ICD_FILENAMES: "/nonexistent" });
    await server.upload([[sample, "sample.wav"]]);

    await finished(server);

    const list = await server.list();
    expect(list).toContain('class="done"');
    expect(list).toContain("CPU（フォールバック）");
    expect(list).not.toContain(">GPU</span>");
  }, 11 * minutes);

  test("cancelling during the GPU run leaves nothing behind, and the next job runs on the GPU", async () => {
    const server = await start();
    const pgid = await computing(server);
    const cancel = /hx-post="([^"]+\/cancel)"/.exec(await server.list())![1]!;

    await server.post(cancel);

    expect(survivors(pgid)).toEqual([]);
    expect(engineRunning()).toBe(false);
    expect(readdirSync(box.env.WORK_DIR)).toEqual([]);
    await server.upload([[sample, "again.wav"]]);
    await finished(server);
    const list = await server.list();
    expect(list).toContain('class="done"');
    expect(list).toContain(">GPU</span>");
  }, 11 * minutes);

  // SIGKILL gives the server no chance to clean up: only the script's stdin watchdog can stop the job
  test.each(["SIGTERM", "SIGKILL"] as const)("%s of the server mid-run leaves no process behind", async (signal) => {
    const server = await start();
    const pgid = await computing(server);

    await server.stop(signal);

    await waitFor(() => survivors(pgid).length === 0, 10_000);
    expect(engineRunning()).toBe(false);
  }, 3 * minutes);
});
