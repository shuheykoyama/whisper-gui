import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root } from "./helpers.ts";

const dir = mkdtempSync(join(tmpdir(), "ojf2srt-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Segment = { text: string; offsets: { from: number; to: number }; words?: unknown[] };

/** Runs the script on a -ojf style JSON and returns what it printed. */
async function srt(transcription: Segment[]) {
  const path = join(dir, `${Math.random()}.json`);
  await Bun.write(path, JSON.stringify({ transcription }));
  const result = Bun.spawnSync(["bun", join(root, "scripts", "ojf2srt.ts"), path]);
  expect(result.exitCode).toBe(0);
  return result.stdout.toString();
}

const word = (text: string, from: number, to: number) => ({ text, offsets: { from, to } });

test("no segments, or only blank ones, print nothing", async () => {
  expect(await srt([])).toBe("");
  expect(await srt([{ text: "  ", offsets: { from: 0, to: 1000 }, words: [] }])).toBe("");
});

test("a segment without words becomes one cue", async () => {
  expect(await srt([{ text: "こんにちは", offsets: { from: 3_723_045, to: 3_724_000 }, words: [] }])).toBe(
    "1\n01:02:03,045 --> 01:02:04,000\nこんにちは\n\n",
  );
});

test("punctuation missing from the word list is restored, and cues end at sentence ends", async () => {
  const out = await srt([
    {
      text: "はい。ありがとう",
      offsets: { from: 0, to: 2000 },
      words: [word("はい", 0, 500), word("ありがとう", 600, 2000)],
    },
  ]);

  expect(out).toBe("1\n00:00:00,000 --> 00:00:00,500\nはい。\n\n2\n00:00:00,600 --> 00:00:02,000\nありがとう\n\n");
});
