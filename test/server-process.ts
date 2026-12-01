import { join } from "node:path";
import { root } from "./helpers.ts";

/** Starts the real server in its own process and waits until it listens. */
export async function startServer(env: Record<string, string>) {
  const child = Bun.spawn(["bun", join(root, "src", "server.ts")], {
    env: { ...process.env, PORT: "0", ...env },
    stdout: "pipe",
    stderr: "inherit",
  });
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let output = "";
  let url: string | undefined;
  while (!url) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`the server exited before listening: ${output}`);
    output += decoder.decode(value, { stream: true });
    url = /http:\/\/127\.0\.0\.1:(\d+)/.exec(output)?.[0];
  }
  reader.releaseLock();
  const port = Number(new URL(url).port);

  return {
    child,
    url,
    port,
    list: async () => (await fetch(`${url}/jobs`)).text(),
    /** Posts files the way the page does. */
    upload(files: [content: Blob, name: string][], headers: Record<string, string> = {}) {
      const form = new FormData();
      for (const [content, name] of files) form.append("file", content, name);
      return fetch(`${url}/jobs`, { method: "POST", body: form, headers: { origin: url!, ...headers } });
    },
    post: (path: string) => fetch(`${url}${path}`, { method: "POST", headers: { origin: url! } }),
    async stop(signal: NodeJS.Signals = "SIGTERM") {
      child.kill(signal);
      await child.exited;
    },
  };
}
