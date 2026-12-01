import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ffmpeg, sandbox, silence, transcribeScript, whisperRuns } from "./helpers.ts";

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

test("writes out.srt and passes the fixed flags to whisper", async () => {
  const result = run(input("wav", silence(1)));

  expect(result).toMatchObject({ code: 0, stdout: "" });
  expect(result.stderr).toContain("progress =  42%");
  expect(existsSync(join(work, "out.srt"))).toBe(true);
  const [first] = await whisperRuns(box.env.FAKE_LOG);
  expect(first?.args).toBe(
    `-ng -m ${box.env.WHISPER_MODEL} -f ${work}/audio.wav -l ja -t 8 -mc 0 ` +
      `--vad --vad-model ${box.env.VAD_MODEL} -osrt -of ${work}/out -pp`,
  );
  expect(first?.niceness).toBe(0);
});

test("fewer than 8 threads runs whisper at niceness 19", async () => {
  expect(run(input("wav", silence(1)), { WHISPER_THREADS: "4" }).code).toBe(0);

  const [first] = await whisperRuns(box.env.FAKE_LOG);
  expect(first?.args).toContain("-t 4 ");
  expect(first?.niceness).toBe(19);
});

const sample = join(homedir(), "Downloads", "sample2.wav");
describe.skipIf(!existsSync(sample))("formats generated from the 2-minute sample", () => {
  const codecs = { m4a: "aac", mp3: "libmp3lame", ogg: "libopus", flac: "flac", wav: "pcm_s16le" };

  test.each(Object.entries(codecs))("converts %s", (extension, codec) => {
    const result = run(input(extension, ["-i", sample, "-c:a", codec]));

    expect(result.code).toBe(0);
    // 120 s of audio; lossy codecs may pad by a fraction of a second
    expect(Math.floor(statSync(join(work, "audio.wav")).size / 32_000)).toBe(120);
  });
});

test("audio over 90 minutes exits with 3 and never starts whisper", async () => {
  const result = run(input("flac", [...silence(5401), "-c:a", "flac"]));

  expect(result.code).toBe(3);
  expect(result.stderr).toContain("limit of 5400 seconds");
  expect(await whisperRuns(box.env.FAKE_LOG)).toEqual([]);
}, 120_000);

test("the limit is judged in whole seconds and conversion stops just past it", () => {
  expect(run(input("wav", silence("2.9")), { MAX_SECONDS: "2" }).code).toBe(0);
  expect(run(input("wav", silence("3")), { MAX_SECONDS: "2" }).code).toBe(3);
  expect(run(input("wav", silence(60)), { MAX_SECONDS: "2" }).code).toBe(3);
  expect(statSync(join(work, "audio.wav")).size).toBeLessThan(5 * 32_000);
});

test("whisper's own exit status 3 is not mistaken for audio that is too long", () => {
  const result = run(input("wav", silence(1)), { FAKE_EXIT: "3" });

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("whisper-cli exited with status 3");
});

test("a run that writes no SRT fails", () => {
  expect(run(input("wav", silence(1)), { FAKE_SRT: "none" }).code).toBe(1);
});

test("a file without audio fails before whisper", async () => {
  const path = join(work, "input");
  await Bun.write(path, "not audio");

  expect(run(path).code).toBe(1);
  expect(await whisperRuns(box.env.FAKE_LOG)).toEqual([]);
});

test.each(["WHISPER_BIN", "WHISPER_MODEL", "VAD_MODEL"])("a missing %s is reported by name", (name) => {
  const result = run(input("wav", silence(1)), { [name]: join(box.dir, "missing") });

  expect(result.code).toBe(1);
  expect(result.stderr).toContain(`${box.dir}/missing`);
});

test.each(["0", "08", "x"])("rejects WHISPER_THREADS=%s", (value) => {
  expect(run(input("wav", silence(1)), { WHISPER_THREADS: value }).code).toBe(1);
});
