// A process that owns a queue, so that a test can SIGKILL it the way a crashed server dies.
import { createQueue } from "../src/jobs.ts";
import { transcribeScript } from "./helpers.ts";

const queue = createQueue({
  outDir: process.env.OUT_DIR!,
  workDir: process.env.WORK_DIR!,
  script: transcribeScript,
  env: process.env,
});
queue.recover();
await queue.add(Bun.file(process.argv[2]!), "orphan.wav");
