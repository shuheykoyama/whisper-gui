import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const root = join(import.meta.dir, "..");
export const transcribeScript = join(root, "scripts", "transcribe.sh");

/** A throwaway directory holding stand-ins for the models, so tests never touch the real ones. */
export async function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "whisper-gui-test-"));
  const env = {
    WHISPER_BIN: join(import.meta.dir, "fake-whisper.sh"),
    WHISPER_MODEL: join(dir, "model.bin"),
    VAD_MODEL: join(dir, "vad.bin"),
    FAKE_LOG: join(dir, "whisper.log"),
    OUT_DIR: join(dir, "out"),
    WORK_DIR: join(dir, "work"),
  };
  await Bun.write(env.WHISPER_MODEL, "");
  await Bun.write(env.VAD_MODEL, "");
  return { dir, env, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Generates audio with ffmpeg; `args` are everything before the output path. */
export function ffmpeg(args: string[], output: string) {
  const result = Bun.spawnSync(["ffmpeg", "-nostdin", "-loglevel", "error", "-y", ...args, output], {
    stderr: "pipe",
  });
  if (!result.success) throw new Error(result.stderr.toString());
}

export const silence = (seconds: number | string) => [
  "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", String(seconds),
];

/** The log written by the fake whisper: one line per run. */
export async function whisperRuns(logPath: string) {
  const log = Bun.file(logPath);
  if (!(await log.exists())) return [];
  return (await log.text()).trim().split("\n").map((line) => {
    const [pid, niceness, ...args] = line.split(" ");
    return { pid: Number(pid), niceness: Number(niceness), args: args.join(" ") };
  });
}

export function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("timed out waiting for a condition");
    await Bun.sleep(25);
  }
}
