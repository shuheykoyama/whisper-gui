import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createQueue, outputName, type Queue } from "../src/jobs.ts";
import { ffmpeg, isAlive, sandbox, silence, transcribeScript, waitFor, engineRuns } from "./helpers.ts";

let box: Awaited<ReturnType<typeof sandbox>>;
let audio: string;
let queues: Queue[] = [];

beforeEach(async () => {
  box = await sandbox();
  audio = join(box.dir, "a.wav");
  ffmpeg(silence(1), audio);
});
afterEach(async () => {
  await Promise.all(queues.map((queue) => queue.shutdown()));
  queues = [];
  box.cleanup();
});

function start(env: Record<string, string> = {}) {
  const queue = createQueue({
    outDir: box.env.OUT_DIR,
    workDir: box.env.WORK_DIR,
    script: transcribeScript,
    env: { ...process.env, ...box.env, ...env },
  });
  queue.recover();
  queues.push(queue);
  return queue;
}

const add = (queue: Queue, name = "a.wav") => queue.add(Bun.file(audio), name);
const settled = (queue: Queue) =>
  waitFor(() => queue.list().every((job) => job.state === "done" || job.state === "failed"));
const running = (count: number) => waitFor(async () => (await engineRuns(box.env.FAKE_LOG)).length === count);
const outputs = () => readdirSync(box.env.OUT_DIR).sort();
const workEntries = () => readdirSync(box.env.WORK_DIR);

test("runs one job at a time and moves each SRT into the output directory", async () => {
  const queue = start({ FAKE_LOCK: join(box.dir, "lock"), FAKE_SLEEP: "0.3" });
  await Promise.all([add(queue, "one.wav"), add(queue, "two.m4a"), add(queue, "three.mp3")]);
  expect(queue.list().filter((job) => job.state === "running")).toHaveLength(1);

  await settled(queue);

  expect(queue.list().map((job) => job.state)).toEqual(["done", "done", "done"]);
  expect(outputs()).toHaveLength(3);
  expect(workEntries()).toEqual([]);
});

test("the same name uploaded twice produces two files", async () => {
  const queue = start();
  await Promise.all([add(queue, "same.wav"), add(queue, "same.wav")]);
  await settled(queue);

  expect(outputs()).toHaveLength(2);
  for (const file of outputs()) expect(file).toMatch(/^\d{8}-\d{6}-\d{4}_same\.srt$/);
});

test("reports the engine's progress and stage while it runs", async () => {
  const queue = start({ FAKE_SLEEP: "1" });
  const id = await add(queue);

  await waitFor(() => queue.get(id)?.progress === 42);
  expect(queue.get(id)?.stage).toBe("asr");
  expect(queue.get(id)?.state).toBe("running");
});

test("records the engine and the time of every stage, and logs them in one line", async () => {
  const log = spyOn(console, "log");
  const queue = start();
  const id = await add(queue);
  await settled(queue);

  const job = queue.get(id)!;
  expect(job.engine).toBe("gpu");
  expect(Object.keys(job.timings)).toEqual(["convert", "vad", "asr", "srt"]);
  expect(log.mock.calls.map(([line]) => line)).toContainEqual(
    expect.stringMatching(
      new RegExp(`^job ${id} done engine=gpu convert=[\\d.]+s vad=[\\d.]+s asr=[\\d.]+s srt=[\\d.]+s total=[\\d.]+s$`),
    ),
  );
  log.mockRestore();
});

test("the engine is named while recognition runs, not afterwards", async () => {
  const queue = start({ FAKE_SLEEP: "1" });
  const id = await add(queue);

  await waitFor(() => queue.get(id)?.engine === "gpu");

  expect(queue.get(id)).toMatchObject({ state: "running", stage: "asr", fallback: null });
});

test("a GPU that is missing is known while the job runs, with its reason", async () => {
  const queue = start({ FAKE_SLEEP: "1", FAKE_GPU: "silent-cpu" });
  const id = await add(queue);

  await waitFor(() => queue.get(id)?.engine === "cpu-fallback");

  expect(queue.get(id)).toMatchObject({ state: "running", fallback: "unavailable" });
});

test("a GPU run that failed and was repeated records that reason", async () => {
  const queue = start({ FAKE_GPU: "fail" });
  const id = await add(queue);
  await settled(queue);

  expect(queue.get(id)).toMatchObject({ state: "done", engine: "cpu-fallback", fallback: "failed" });
});

test("overall progress only goes up and ends at 100", async () => {
  const queue = start({ FAKE_SLEEP: "1" });
  const id = await add(queue);
  const seen: number[] = [];

  await waitFor(() => {
    seen.push(queue.get(id)!.overall);
    return queue.get(id)!.state === "done";
  });

  expect(seen.at(-1)).toBe(100);
  expect(seen.slice(1)).toEqual(seen.slice(1).toSorted((a, b) => a - b));
  // recognition started, so the 3 % of convert and VAD were counted before the end
  expect(Math.max(...seen.slice(0, -1))).toBeGreaterThanOrEqual(3);
});

test("a failure records the stage it happened in", async () => {
  const queue = start({ FAKE_EXIT: "10" });
  const tooLong = start({ MAX_SECONDS: "1" });
  const [crashed, long] = await Promise.all([add(queue), (async () => { ffmpeg(silence(3), audio); return add(tooLong); })()]);
  await Promise.all([settled(queue), settled(tooLong)]);

  expect(queue.get(crashed)?.failedStage).toBe("asr");
  expect(tooLong.get(long)?.failedStage).toBe("convert");
});

test.each(["fail", "silent-cpu"])("the engine is cpu-fallback when the GPU does not do the work (%s)", async (mode) => {
  const queue = start({ FAKE_GPU: mode });
  const id = await add(queue);
  await settled(queue);

  expect(queue.get(id)).toMatchObject({ state: "done", engine: "cpu-fallback" });
});

test("a result without speech has no engine and is marked silent", async () => {
  const queue = start({ FAKE_NO_SPEECH: "1" });
  const id = await add(queue);
  await settled(queue);

  expect(queue.get(id)).toMatchObject({ state: "done", engine: null, silent: true });
});

test("a failure keeps the last lines of stderr, without progress lines", async () => {
  const queue = start({ FAKE_EXIT: "10" });
  const id = await add(queue);
  await settled(queue);

  const job = queue.get(id)!;
  expect(job.state).toBe("failed");
  // the GPU run failed, so the job was repeated on the CPU, which failed too
  expect(job.error).toContain("crispasr-vk failed with status 10, running again on the CPU");
  expect(job.error.at(-1)).toBe("error: crispasr exited with status 10");
  expect(job.error.some((line) => line.includes("progress =") || /^(stage|engine): /.test(line))).toBe(false);
  expect(job.stage).toBe("asr");
  expect(outputs()).toEqual([]);
  expect(workEntries()).toEqual([]);
});

test("audio over the limit fails with the reason", async () => {
  const queue = start({ MAX_SECONDS: "1" });
  ffmpeg(silence(3), audio);
  const id = await add(queue);
  await settled(queue);

  expect(queue.get(id)?.error.at(-1)).toContain("longer than the limit of 1 seconds");
  expect(await engineRuns(box.env.FAKE_LOG)).toEqual([]);
});

test("cancelling a queued job removes it and its upload", async () => {
  const queue = start({ FAKE_SLEEP: "30" });
  const first = await add(queue);
  const second = await add(queue);

  await queue.cancel(second);

  expect(queue.list().map((job) => job.id)).toEqual([first]);
  expect(workEntries()).toEqual([first]);
});

test("cancelling the running job stops the engine and starts the next one", async () => {
  const queue = start({ FAKE_SLEEP: "30" });
  const first = await add(queue);
  const second = await add(queue);
  await running(1);

  await queue.cancel(first);

  const [run] = await engineRuns(box.env.FAKE_LOG);
  expect(isAlive(run!.pid)).toBe(false);
  expect(queue.get(first)).toBeUndefined();
  expect(queue.get(second)?.state).toBe("running");
  expect(workEntries()).toEqual([second]);
  expect(outputs()).toEqual([]);
});

test("a process that ignores SIGTERM is killed", async () => {
  const queue = start({ FAKE_SLEEP: "30", FAKE_IGNORE_TERM: "1" });
  const id = await add(queue);
  await running(1);

  await queue.cancel(id);

  expect(isAlive((await engineRuns(box.env.FAKE_LOG))[0]!.pid)).toBe(false);
}, 15_000);

test("shutdown stops the running job and drops the queue", async () => {
  const queue = start({ FAKE_SLEEP: "30" });
  await add(queue);
  await add(queue);
  await running(1);

  await queue.shutdown();

  expect(queue.list()).toEqual([]);
  expect(workEntries()).toEqual([]);
  const runs = await engineRuns(box.env.FAKE_LOG);
  expect(runs).toHaveLength(1);
  expect(isAlive(runs[0]!.pid)).toBe(false);
});

test("SIGKILL of the owning process still stops the engine", async () => {
  const host = Bun.spawn(["bun", join(import.meta.dir, "queue-host.ts"), audio], {
    env: { ...process.env, ...box.env, FAKE_SLEEP: "30" },
  });
  await running(1);
  const { pid } = (await engineRuns(box.env.FAKE_LOG))[0]!;
  expect(isAlive(pid)).toBe(true);

  host.kill("SIGKILL");

  await waitFor(() => !isAlive(pid), 5000);
});

test("a restart lists the SRT files, including silent ones", async () => {
  const queue = start({ FAKE_SRT: "empty" });
  const id = await add(queue, "quiet.wav");
  await settled(queue);
  expect(queue.get(id)?.silent).toBe(true);
  await Bun.write(join(box.env.OUT_DIR, "someone else's.srt"), "1\n");
  await Bun.write(join(box.env.OUT_DIR, "notes.txt"), "");
  await Bun.write(join(box.env.OUT_DIR, "._hidden.srt"), "");

  const restarted = start();

  expect(restarted.list().map(({ id, name, state, silent }) => ({ id, name, state, silent }))).toEqual([
    { id: "someone else's", name: "someone else's", state: "done", silent: false },
    { id, name: "quiet", state: "done", silent: true },
  ]);
});

test("startup removes job leftovers and nothing else from the work directory", async () => {
  const leftover = join(box.env.WORK_DIR, "20260101-000000-0000");
  const unrelated = join(box.env.WORK_DIR, "keep-me");
  mkdirSync(leftover, { recursive: true });
  mkdirSync(unrelated);

  start();

  expect(existsSync(leftover)).toBe(false);
  expect(existsSync(unrelated)).toBe(true);
});

test("output names drop the extension and anything that is not safe in a file name", () => {
  expect(outputName("会議 メモ.m4a")).toBe("会議 メモ");
  expect(outputName("../../etc/a:b\\c\nd.wav")).toBe(".._.._etc_a_b_c_d");
  expect(outputName("<script>.wav")).toBe("<script>");
  expect(outputName(".wav")).toBe("audio");
  // decomposed kana (as macOS may send them) become the composed form
  expect(outputName("が.wav")).toBe("が");
  const long = outputName(`${"あ".repeat(100)}.wav`);
  expect(Buffer.byteLength(long)).toBe(198);
});

test("a very long Japanese name still produces a file", async () => {
  const queue = start();
  await add(queue, `${"長".repeat(150)}.wav`);
  await settled(queue);

  expect(queue.list()[0]?.state).toBe("done");
});
