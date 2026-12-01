import { randomInt } from "node:crypto";
import { linkSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

export type JobState = "queued" | "running" | "done" | "failed";

export type Job = {
  readonly id: string;
  /** The name shown to the user. */
  readonly name: string;
  state: JobState;
  /** Percentage reported by whisper-cli; null until the first report. */
  progress: number | null;
  startedAt: number | null;
  endedAt: number | null;
  /** Why the job failed. */
  error: string[];
  /** The SRT in the output directory, once done. */
  srtPath: string | null;
  /** Done, but no speech was found. */
  silent: boolean;
};

export type QueueConfig = {
  outDir: string;
  workDir: string;
  script: string;
  /** Environment of the script; its settings are read from here. */
  env: Record<string, string | undefined>;
};

const idPattern = /^\d{8}-\d{6}-\d{4}$/;
const progressPattern = /progress =\s*(\d+)%/;
const tailLines = 5;
const killGraceMs = 5000;
// APFS allows 255 bytes per name; this leaves room for "<id>_" and ".srt"
const maxNameBytes = 200;

/** Turns an uploaded file name into the part of the output file name after the id. */
export function outputName(uploadName: string) {
  const cleaned = uploadName
    .normalize("NFC")
    .replace(/\.[^./\\]*$/, "") // extension
    .replace(/[/\\:\p{Cc}]/gu, "_");
  let name = "";
  let bytes = 0;
  // cut between code points, never inside a UTF-8 sequence
  for (const char of cleaned) {
    bytes += Buffer.byteLength(char);
    if (bytes > maxNameBytes) break;
    name += char;
  }
  return name || "audio";
}

function newId(now = new Date()) {
  const two = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`;
  const time = `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  return `${date}-${time}-${String(randomInt(10_000)).padStart(4, "0")}`;
}

/** Terminates a process group and resolves once none of its members is left. */
async function killGroup(pgid: number) {
  // a negative pid addresses the group; false means there is nothing left to signal
  const signal = (name: NodeJS.Signals | 0) => {
    try {
      process.kill(-pgid, name);
      return true;
    } catch {
      return false;
    }
  };
  if (!signal("SIGTERM")) return;
  const deadline = Date.now() + killGraceMs;
  while (signal(0)) {
    if (Date.now() >= deadline) signal("SIGKILL");
    await Bun.sleep(50);
  }
}

/** Reads the script's stderr: records progress and keeps the last other lines. */
async function followStderr(stderr: ReadableStream<Uint8Array>, job: Job) {
  const tail: string[] = [];
  const decoder = new TextDecoder();
  let pending = "";
  const take = (line: string) => {
    const progress = progressPattern.exec(line);
    if (progress) job.progress = Number(progress[1]);
    else if (line.trim()) tail.push(line);
    if (tail.length > tailLines) tail.shift();
  };
  for await (const chunk of stderr) {
    // the last element is an unfinished line and waits for the next chunk
    const lines = (pending + decoder.decode(chunk, { stream: true })).split(/[\r\n]+/);
    pending = lines.pop() ?? "";
    lines.forEach(take);
  }
  take(pending + decoder.decode());
  return tail;
}

/** A serial transcription queue. Failed jobs live only in memory. */
export function createQueue({ outDir, workDir, script, env }: QueueConfig) {
  const jobs = new Map<string, Job>(); // in order of arrival
  let active: { job: Job; cancelled: boolean; pgid: number; finished: Promise<void> } | null = null;
  let stopped = false;

  const workPath = (id: string) => join(workDir, id);
  const removeWork = (id: string) => rmSync(workPath(id), { recursive: true, force: true });

  /** Creates the output and work directories, removes leftovers and lists earlier results. */
  function recover() {
    mkdirSync(outDir, { recursive: true });
    mkdirSync(workDir, { recursive: true });
    // only directories named like a job: WORK_DIR may point somewhere with other files
    for (const entry of readdirSync(workDir, { withFileTypes: true })) {
      if (entry.isDirectory() && idPattern.test(entry.name)) removeWork(entry.name);
    }
    const files = readdirSync(outDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".srt") && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort();
    for (const file of files) {
      const stem = file.slice(0, -".srt".length);
      const [, prefix, rest] = /^(\d{8}-\d{6}-\d{4})_(.+)$/.exec(stem) ?? [];
      // files not written by this app keep their whole stem as id and name
      const id = prefix && !jobs.has(prefix) ? prefix : stem;
      const srtPath = join(outDir, file);
      jobs.set(id, {
        id,
        name: rest ?? stem,
        state: "done",
        progress: null,
        startedAt: null,
        endedAt: null,
        error: [],
        srtPath,
        silent: statSync(srtPath).size === 0,
      });
    }
  }

  /** Reserves an id by creating its work directory. */
  function reserveId() {
    for (;;) {
      const id = newId();
      if (jobs.has(id)) continue;
      try {
        mkdirSync(workPath(id));
        return id;
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      }
    }
  }

  async function add(upload: Blob, name: string) {
    const id = reserveId();
    const job: Job = {
      id,
      name: name || "audio",
      state: "queued",
      progress: null,
      startedAt: null,
      endedAt: null,
      error: [],
      srtPath: null,
      silent: false,
    };
    try {
      await Bun.write(join(workPath(id), "input"), upload);
      jobs.set(id, job);
    } catch (error) {
      removeWork(id);
      jobs.set(id, { ...job, state: "failed", error: [String(error)] });
    }
    startNext();
    return id;
  }

  function startNext() {
    if (active || stopped) return;
    const job = [...jobs.values()].find((candidate) => candidate.state === "queued");
    if (!job) return;
    job.state = "running";
    job.startedAt = Date.now();

    let child;
    try {
      child = Bun.spawn(["/bin/bash", script, join(workPath(job.id), "input"), workPath(job.id)], {
        detached: true, // its own process group, so that every descendant can be signalled
        stdin: "pipe", // closes when this process dies; the script then stops itself
        stdout: "ignore",
        stderr: "pipe",
        env: { ...env, KILL_ON_STDIN_EOF: "1" },
      });
    } catch (error) {
      fail(job, [String(error)]);
      removeWork(job.id);
      startNext();
      return;
    }
    const run = { job, cancelled: false, pgid: child.pid, finished: Promise.resolve() };
    active = run;
    run.finished = (async () => {
      const [tail, code] = await Promise.all([
        followStderr(child.stderr, job),
        // whatever outlives the script is stopped before the next job may start
        child.exited.then(async (status) => {
          await killGroup(child.pid);
          return status;
        }),
      ]);
      // no await below: a cancel cannot slip in between the check and the result
      if (run.cancelled) jobs.delete(job.id);
      else if (code === 0) publish(job);
      else fail(job, tail.length > 0 ? tail : [`transcribe.sh exited with status ${code}`]);
    })()
      .catch(async (error) => {
        await killGroup(child.pid); // the next job must not start beside a live one
        fail(job, [String(error)]);
      })
      .finally(() => {
        removeWork(job.id);
        active = null;
        startNext();
      });
  }

  function fail(job: Job, error: string[]) {
    job.state = "failed";
    job.endedAt = Date.now();
    job.error = error;
  }

  function publish(job: Job) {
    const destination = join(outDir, `${job.id}_${outputName(job.name)}.srt`);
    // link, unlike rename, refuses to replace an existing file
    linkSync(join(workPath(job.id), "out.srt"), destination);
    job.srtPath = destination;
    job.silent = statSync(destination).size === 0;
    job.state = "done";
    job.endedAt = Date.now();
  }

  /** Removes a queued job, or stops the running one. Other jobs are left alone. */
  async function cancel(id: string) {
    if (active?.job.id === id) {
      const run = active;
      run.cancelled = true;
      await killGroup(run.pgid);
      await run.finished;
    } else if (jobs.get(id)?.state === "queued") {
      jobs.delete(id);
      removeWork(id);
    }
  }

  /** Stops the running job and drops the queue. */
  async function shutdown() {
    stopped = true;
    const waiting = [...jobs.values()].filter((job) => job.state === "queued");
    await Promise.all([...waiting.map((job) => cancel(job.id)), active && cancel(active.job.id)]);
  }

  return {
    recover,
    add,
    cancel,
    shutdown,
    get: (id: string) => jobs.get(id),
    /** Newest first. */
    list: () => [...jobs.values()].reverse(),
  };
}

export type Queue = ReturnType<typeof createQueue>;
