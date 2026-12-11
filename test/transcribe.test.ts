import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { engineRuns, ffmpeg, root, sandbox, silence, transcribeScript } from "./helpers.ts";

let box: Awaited<ReturnType<typeof sandbox>>;
let work: string;

beforeEach(async () => {
  box = await sandbox();
  work = join(box.dir, "w");
  mkdirSync(work);
});
afterEach(() => box.cleanup());

/** The server stores uploads without an extension, so the tests feed the script the same way. */
function input(extension: string, args: string[]) {
  const source = join(box.dir, `source.${extension}`);
  ffmpeg(args, source);
  const path = join(work, "input");
  copyFileSync(source, path);
  return path;
}

function run(path: string, env: Record<string, string> = {}) {
  const result = Bun.spawnSync(["/bin/bash", transcribeScript, path, work], {
    env: { ...process.env, ...box.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

const markers = (stderr: string, kind: "stage" | "engine") =>
  stderr.split("\n").filter((line) => line.startsWith(`${kind}: `)).map((line) => line.slice(kind.length + 2));
/** Every line the server reads, in the order it arrives. */
const reports = (stderr: string) => stderr.split("\n").filter((line) => /^(stage|engine|fallback): /.test(line));
const asrRuns = () => engineRuns(box.env.FAKE_LOG);
const srtSize = () => statSync(join(work, "out.srt")).size;

test("runs the four stages in order with the fixed flags", async () => {
  const result = run(input("wav", silence(1)));

  expect(result).toMatchObject({ code: 0, stdout: "" });
  expect(markers(result.stderr, "stage")).toEqual(["convert", "vad", "asr", "srt"]);
  // the engine is named while it runs, not after the stage
  expect(reports(result.stderr)).toEqual(["stage: convert", "stage: vad", "stage: asr", "engine: gpu", "stage: srt"]);
  expect(result.stderr).toContain("progress =  42%");
  expect(await Bun.file(join(work, "out.srt")).text()).toContain("hello");
  expect(existsSync(join(work, "vadpad.json"))).toBe(true);
  const [vad] = await engineRuns(box.env.FAKE_LOG, "vad");
  expect(vad?.name).toBe("crispasr");
  expect(vad?.args).toBe(
    `-f ${work}/audio.wav --vad -vm ${box.env.VAD_MODEL} --require-vad --vad-export-raw ${work}/vad.json`,
  );
  const [asr] = await asrRuns();
  expect(asr?.name).toBe("crispasr-vk");
  expect(asr?.args).toBe(
    `--gpu-backend vulkan --device 0 -m ${box.env.CRISPASR_MODEL} -f ${work}/audio.wav -l ja -t 8 ` +
      `--vad-import ${work}/vadpad.json -ojf -of ${work}/out -pp`,
  );
});

test("the thread count is passed on", async () => {
  expect(run(input("wav", silence(1)), { CRISPASR_THREADS: "4" }).code).toBe(0);

  expect((await asrRuns())[0]?.args).toContain(" -t 4 ");
});

// the 2-minute test material is the start of the benchmark recording, which is not in the repository
const recording = join(root, "bench", "audio", "clip5.wav");
describe.skipIf(!existsSync(recording))("formats generated from the start of the benchmark recording", () => {
  const codecs = { m4a: "aac", mp3: "libmp3lame", ogg: "libopus", flac: "flac", wav: "pcm_s16le" };

  test.each(Object.entries(codecs))("converts %s", (extension, codec) => {
    const result = run(input(extension, ["-t", "120", "-i", recording, "-c:a", codec]));

    expect(result.code).toBe(0);
    // 120 s of audio; lossy codecs may pad by a fraction of a second
    expect(Math.floor(statSync(join(work, "audio.wav")).size / 32_000)).toBe(120);
  });
});

test("audio over 90 minutes exits with 3 and never starts an engine", async () => {
  const result = run(input("flac", [...silence(5401), "-c:a", "flac"]));

  expect(result.code).toBe(3);
  expect(result.stderr).toContain("limit of 5400 seconds");
  expect(await engineRuns(box.env.FAKE_LOG, "any")).toEqual([]);
}, 120_000);

test("the limit is judged in whole seconds and conversion stops just past it", () => {
  expect(run(input("wav", silence("2.9")), { MAX_SECONDS: "2" }).code).toBe(0);
  expect(run(input("wav", silence("3")), { MAX_SECONDS: "2" }).code).toBe(3);
  expect(run(input("wav", silence(60)), { MAX_SECONDS: "2" }).code).toBe(3);
  expect(statSync(join(work, "audio.wav")).size).toBeLessThan(5 * 32_000);
});

test("a GPU run that fails is repeated once on the CPU", async () => {
  const result = run(input("wav", silence(1)), { FAKE_GPU: "fail" });

  expect(result.code).toBe(0);
  expect(reports(result.stderr).slice(2)).toEqual(["stage: asr", "engine: cpu-fallback", "fallback: failed", "stage: srt"]);
  const runs = await asrRuns();
  expect(runs.map((r) => r.name)).toEqual(["crispasr-vk", "crispasr"]);
  expect(runs[1]?.args).not.toContain("--gpu-backend");
  expect(await Bun.file(join(work, "out.srt")).text()).toContain("hello");
});

test("Vulkan that is unavailable but exits 0 keeps its CPU result and is reported as a fallback", async () => {
  const result = run(input("wav", silence(1)), { FAKE_GPU: "silent-cpu" });

  expect(result.code).toBe(0);
  expect(reports(result.stderr).slice(2)).toEqual(["stage: asr", "engine: cpu-fallback", "fallback: unavailable", "stage: srt"]);
  expect((await asrRuns()).map((r) => r.name)).toEqual(["crispasr-vk"]);
});

test("when the CPU run fails as well the job fails, and the status is not taken for 'too long'", async () => {
  const result = run(input("wav", silence(1)), { FAKE_EXIT: "3" });

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("crispasr exited with status 3");
  expect(await asrRuns()).toHaveLength(2);
});

test("a last stderr line without a newline is passed on", () => {
  const result = run(input("wav", silence(1)), { FAKE_PARTIAL: "1", FAKE_EXIT: "10" });

  expect(result.stderr).toMatch(/^partial line$/m);
});

test("a run that writes no JSON fails", () => {
  expect(run(input("wav", silence(1)), { FAKE_SRT: "none" }).code).toBe(1);
});

test("no speech gives a 0-byte SRT without starting the transcription", async () => {
  const result = run(input("wav", silence(1)), { FAKE_NO_SPEECH: "1" });

  expect(result.code).toBe(0);
  expect(srtSize()).toBe(0);
  expect(markers(result.stderr, "engine")).toEqual([]);
  expect(await asrRuns()).toEqual([]);
});

test("a transcript without text gives a 0-byte SRT", () => {
  expect(run(input("wav", silence(1)), { FAKE_SRT: "empty" }).code).toBe(0);
  expect(srtSize()).toBe(0);
});

test("a file without audio fails before any engine", async () => {
  const path = join(work, "input");
  await Bun.write(path, "not audio");

  expect(run(path).code).toBe(1);
  expect(await engineRuns(box.env.FAKE_LOG, "any")).toEqual([]);
});

test.each(["CRISPASR_BIN", "CRISPASR_VK_BIN", "CRISPASR_MODEL", "VAD_MODEL"])("a missing %s is reported by name", (name) => {
  const result = run(input("wav", silence(1)), { [name]: join(box.dir, "missing") });

  expect(result.code).toBe(1);
  expect(result.stderr).toContain(`${box.dir}/missing`);
});

test("a missing VAD model says how to get it", () => {
  const result = run(input("wav", silence(1)), { VAD_MODEL: join(box.dir, "missing") });

  expect(result.stderr).toContain("--vad-export-raw");
});

test.each(["0", "08", "x"])("rejects CRISPASR_THREADS=%s", (value) => {
  expect(run(input("wav", silence(1)), { CRISPASR_THREADS: value }).code).toBe(1);
});
