import { stageOrder, type Engine, type Job, type Stage } from "./jobs.ts";

const stageNames: Record<Stage, string> = { convert: "変換", vad: "VAD", asr: "音声認識", srt: "字幕作成" };

export const stageName = (stage: Stage) => stageNames[stage];

export const engineName = (engine: Engine) => (engine === "gpu" ? "GPU" : "CPU（フォールバック）");

/** "m:ss", or "h:mm:ss" from one hour on. */
export function formatClock(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`;
}

/** The sentence for a stage that is running or finished. The engine is named once it is known. */
export function stageLine(stage: Stage, phase: "running" | "done", engine: Engine | null) {
  const where = engine === null ? "" : `（${engine === "gpu" ? "GPU" : "CPU"}）`;
  const lines: Record<Stage, [running: string, done: string]> = {
    convert: ["音声を 16 kHz モノラル WAV に変換しています…", "音声の 16 kHz モノラル WAV への変換完了！"],
    vad: ["VAD（Silero）で発話区間を検出しています…", "VAD（Silero）による発話区間の検出完了！"],
    asr: [`Cohere Transcribe 2${where}で音声認識しています…`, `Cohere Transcribe 2${where}による音声認識完了！`],
    srt: ["単語タイムスタンプから SRT 字幕を作成しています…", "SRT 字幕の作成完了！"],
  };
  return lines[stage][phase === "running" ? 0 : 1];
}

const fallbackReasons = {
  unavailable: "GPU を使えなかったため、CPU で処理しました",
  failed: "GPU での実行が失敗したため、CPU で再実行しました",
};

/** The rows of the log panel as [label, value]; an empty label continues the row above. */
export function logRows(job: Job): [string, string][] {
  const total = job.startedAt !== null && job.endedAt !== null ? formatClock(job.endedAt - job.startedAt) : null;
  if (job.state === "failed") {
    const rows: [string, string][] = [["結果", "失敗"]];
    if (job.failedStage) rows.push(["失敗した段階", stageName(job.failedStage)]);
    if (total) rows.push(["処理時間", total]);
    rows.push(["エラー", job.error.join("\n")]);
    return rows;
  }
  const rows: [string, string][] = [["結果", "成功"]];
  if (job.engine) {
    rows.push(["実行系", engineName(job.engine)]);
    if (job.fallback) rows.push(["", fallbackReasons[job.fallback]]);
  }
  if (total) {
    rows.push(["処理時間", `合計 ${total}`]);
    const parts = stageOrder.filter((stage) => job.timings[stage] !== undefined)
      .map((stage) => `${stageName(stage)} ${formatClock(job.timings[stage]!)}`);
    if (parts.length > 0) rows.push(["", parts.join(" / ")]);
  }
  return rows;
}
