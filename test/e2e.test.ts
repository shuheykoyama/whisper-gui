// Runs the real ffmpeg, caffeinate, nice and whisper-cli. Skipped unless E2E=1
// (`bun run test:e2e`): it takes minutes and needs the whisper.cpp build and models.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ffmpeg, sandbox, silence, waitFor } from "./helpers.ts";
import { startServer } from "./server-process.ts";

const sample = join(homedir(), "Downloads", "sample2.wav");
const minutes = 60_000;

type Process = { pid: number; pgid: number; nice: number; name: string };

function processes(): Process[] {
  const ps = Bun.spawnSync(["ps", "-axo", "pid=,pgid=,nice=,comm="]).stdout.toString();
  return ps.trim().split("\n").map((line) => {
    const [pid, pgid, nice, ...command] = line.trim().split(/\s+/);
    const name = command.join(" ").split("/").at(-1)!;
    return { pid: Number(pid), pgid: Number(pgid), nice: Number(nice), name };
  });
}

const whisperRunning = () => processes().some((p) => p.name === "whisper-cli");

describe.skipIf(process.env.E2E !== "1")("with the real tools", () => {
  let box: Awaited<ReturnType<typeof sandbox>>;
  let servers: Awaited<ReturnType<typeof startServer>>[] = [];

  beforeEach(async () => {
    // two whisper-cli processes must never run at once
    if (whisperRunning()) throw new Error("whisper-cli is already running");
    box = await sandbox();
  });
  afterEach(async () => {
    await Promise.all(servers.map((server) => server.stop()));
    servers = [];
    box.cleanup();
  });

  async function start(threads = "8") {
    // only the directories are redirected: the real binary and models are used
    const server = await startServer({
      OUT_DIR: box.env.OUT_DIR,
      WORK_DIR: box.env.WORK_DIR,
      WHISPER_THREADS: threads,
    });
    servers.push(server);
    return server;
  }

  /** Waits until the job's process group contains `name`, and returns the whole group. */
  async function jobGroup(serverPid: number, name: string) {
    let group: Process[] = [];
    await waitFor(() => {
      const all = processes();
      // the script is the server's direct child and leads its own group
      const leaders = Bun.spawnSync(["pgrep", "-P", String(serverPid)]).stdout.toString().split("\n").map(Number);
      group = all.filter((p) => leaders.includes(p.pgid));
      return group.some((p) => p.name === name);
    }, 60_000);
    return group;
  }

  const survivors = (pgid: number) => processes().filter((p) => p.pgid === pgid);

  test("the 2-minute sample becomes an SRT that stays within the audio", async () => {
    const server = await start();
    await server.upload([[Bun.file(sample), "sample2.wav"]]);

    await waitFor(async () => /class="(done|failed)"/.test(await server.list()), 10 * minutes);

    const list = await server.list();
    expect(list).toContain('class="done"');
    const link = /href="(\/jobs\/[^"]+\/srt)"/.exec(list)![1];
    const response = await fetch(server.url + link);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    const srt = await response.text();
    const ends = [...srt.matchAll(/--> (\d+):(\d+):(\d+),(\d+)/g)].map(
      ([, h, m, s, ms]) => Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000,
    );
    const duration = Number(
      Bun.spawnSync(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", sample])
        .stdout.toString(),
    );
    expect(ends.length).toBeGreaterThan(5);
    expect(Math.max(...ends)).toBeLessThanOrEqual(duration);
    console.log(`last SRT time ${Math.max(...ends)} s, audio ${duration} s, ${ends.length} entries`);
    const [file] = readdirSync(box.env.OUT_DIR);
    expect(await Bun.file(join(box.env.OUT_DIR, file!)).text()).toBe(srt);
    expect(readdirSync(box.env.WORK_DIR)).toEqual([]);
  }, 11 * minutes);

  describe.each([
    ["8", 0],
    ["4", 19],
  ])("whisper-cli with %s threads", (threads, niceness) => {
    async function running() {
      const server = await start(threads);
      await server.upload([[Bun.file(sample), "sample2.wav"]]);
      const group = await jobGroup(server.child.pid, "whisper-cli");
      expect(group.map((p) => p.name)).toContain("caffeinate");
      expect(group.find((p) => p.name === "whisper-cli")?.nice).toBe(niceness);
      await Bun.sleep(5000); // past model loading, into the computation
      expect(whisperRunning()).toBe(true);
      console.log(`threads=${threads} group:`, group.map((p) => `${p.name}(${p.pid})`).join(" "));
      return { server, pgid: group[0]!.pgid };
    }

    test("cancel leaves no process behind", async () => {
      const { server, pgid } = await running();
      const path = /hx-post="([^"]+\/cancel)"/.exec(await server.list())![1]!;

      await server.post(path);

      expect(survivors(pgid)).toEqual([]);
      expect(whisperRunning()).toBe(false);
      expect(readdirSync(box.env.WORK_DIR)).toEqual([]);
    }, 3 * minutes);

    test.each(["SIGTERM", "SIGKILL"] as const)("%s of the server leaves no process behind", async (signal) => {
      const { server, pgid } = await running();

      await server.stop(signal);

      await waitFor(() => survivors(pgid).length === 0, 10_000);
      expect(whisperRunning()).toBe(false);
    }, 3 * minutes);
  });

  test.each(["cancel", "SIGKILL"] as const)("%s during conversion stops ffmpeg", async (how) => {
    // over the limit, so whisper-cli is never started even if the stop came too late
    const long = join(box.dir, "long.flac");
    ffmpeg([...silence(20_000), "-c:a", "flac"], long);
    const upload = join(box.dir, "upload.flac");
    copyFileSync(long, upload);
    const server = await start();
    await server.upload([[Bun.file(upload), "long.flac"]]);
    const group = await jobGroup(server.child.pid, "ffmpeg");
    const pgid = group[0]!.pgid;

    if (how === "cancel") await server.post(/hx-post="([^"]+\/cancel)"/.exec(await server.list())![1]!);
    else await server.stop("SIGKILL");

    await waitFor(() => survivors(pgid).length === 0, 10_000);
    expect(whisperRunning()).toBe(false);
  }, 3 * minutes);
});
