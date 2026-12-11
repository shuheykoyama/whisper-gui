import { expect, test } from "bun:test";
import { overallProgress, type Job } from "../src/jobs.ts";
import { formatClock, logRows, stageLine } from "../src/labels.ts";

const job = (changes: Partial<Job>): Job => ({
  id: "20261212-000000-0000", name: "a.wav", state: "done", progress: null, startedAt: 0, endedAt: 725_000, error: [],
  srtPath: "/x.srt", silent: false, stage: "srt", engine: "gpu", fallback: null, failedStage: null, overall: 100,
  timings: { convert: 15_000, vad: 4_000, asr: 700_000, srt: 6_000 }, ...changes,
});

test("elapsed time is m:ss, and h:mm:ss from one hour", () => {
  expect([0, 999, 59_999, 61_000, 754_000, 3_599_999, 3_600_000, 3_723_000].map(formatClock)).toEqual([
    "0:00", "0:00", "0:59", "1:01", "12:34", "59:59", "1:00:00", "1:02:03",
  ]);
});

test("overall progress weighs the stages 2, 1, 96 and 1 and scales recognition by its percentage", () => {
  expect(overallProgress(null, null)).toBe(0);
  expect(overallProgress("convert", null)).toBe(0);
  expect(overallProgress("vad", null)).toBe(2);
  expect(overallProgress("asr", null)).toBe(3);
  expect(overallProgress("asr", 50)).toBe(51);
  expect(overallProgress("asr", 100)).toBe(99);
  expect(overallProgress("srt", 100)).toBe(99);
});

test("stage sentences follow the copy table, and name the engine only once it is known", () => {
  expect(stageLine("convert", "running", null)).toBe("音声を 16 kHz モノラル WAV に変換しています…");
  expect(stageLine("convert", "done", null)).toBe("音声の 16 kHz モノラル WAV への変換完了！");
  expect(stageLine("vad", "running", null)).toBe("VAD（Silero）で発話区間を検出しています…");
  expect(stageLine("vad", "done", null)).toBe("VAD（Silero）による発話区間の検出完了！");
  expect(stageLine("asr", "running", null)).toBe("Cohere Transcribe 2で音声認識しています…");
  expect(stageLine("asr", "running", "gpu")).toBe("Cohere Transcribe 2（GPU）で音声認識しています…");
  expect(stageLine("asr", "done", "cpu-fallback")).toBe("Cohere Transcribe 2（CPU）による音声認識完了！");
  expect(stageLine("srt", "running", "gpu")).toBe("単語タイムスタンプから SRT 字幕を作成しています…");
  expect(stageLine("srt", "done", "gpu")).toBe("SRT 字幕の作成完了！");
});

test("the log of a success on the GPU", () => {
  expect(logRows(job({}))).toEqual([
    ["結果", "成功"],
    ["実行系", "GPU"],
    ["処理時間", "合計 12:05"],
    ["", "変換 0:15 / VAD 0:04 / 音声認識 11:40 / 字幕作成 0:06"],
  ]);
});

test.each([
  ["unavailable", "GPU を使えなかったため、CPU で処理しました"],
  ["failed", "GPU での実行が失敗したため、CPU で再実行しました"],
] as const)("the log of a CPU fallback gives the reason (%s)", (fallback, reason) => {
  expect(logRows(job({ engine: "cpu-fallback", fallback })).slice(1, 3)).toEqual([
    ["実行系", "CPU（フォールバック）"],
    ["", reason],
  ]);
});

test("a job without speech has no engine row and lists only the stages that ran", () => {
  const rows = logRows(job({ engine: null, silent: true, endedAt: 8_000, timings: { convert: 1_000, vad: 500 } }));

  expect(rows).toEqual([["結果", "成功"], ["処理時間", "合計 0:08"], ["", "変換 0:01 / VAD 0:00"]]);
});

test("the log of a failure names the stage and ends with the error lines", () => {
  const rows = logRows(job({ state: "failed", failedStage: "convert", endedAt: 8_000, error: ["one", "error: two"] }));

  expect(rows).toEqual([["結果", "失敗"], ["失敗した段階", "変換"], ["処理時間", "0:08"], ["エラー", "one\nerror: two"]]);
});

test("a job that failed before it started has only the result and the error", () => {
  const rows = logRows(job({ state: "failed", startedAt: null, endedAt: null, failedStage: null, error: ["disk full"] }));

  expect(rows).toEqual([["結果", "失敗"], ["エラー", "disk full"]]);
});

test("a failure before the first stage has no stage row", () => {
  expect(logRows(job({ state: "failed", failedStage: null, error: ["x"] })).map(([label]) => label)).toEqual([
    "結果", "処理時間", "エラー",
  ]);
});
