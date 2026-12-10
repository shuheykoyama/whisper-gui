// ojf2srt.ts — CrispASR の -ojf（単語タイムスタンプ付き JSON）から字幕向け SRT を作る。
// 認識の区切り（VAD スライス）と表示の区切り（字幕）を分離するための後処理。
//
// 使い方: bun ojf2srt.ts <input.json> [maxSec=10] [maxChars=40] > out.srt

export {}; // top-level await のため、このファイルをモジュールにする

type Word = { text: string; offsets: { from: number; to: number } };
type Segment = { text: string; offsets: { from: number; to: number }; words?: Word[] };
type Unit = { text: string; from: number; to: number };
type Cue = { from: number; to: number; text: string };

const SENTENCE_END = /[。？！?!]$/;
const SOFT_BREAK = /[、,]$/;
const PAUSE_BREAK_MS = 700; // これ以上の無音があれば区切る
const SOFT_PAUSE_MS = 250; // 長さ超過時に区切ってよい無音

// 単語列と本文を突き合わせ、単語に含まれない句読点を直前の単語に付ける。
function toUnits(seg: Segment): Unit[] {
  const words = seg.words ?? [];
  if (words.length === 0) {
    return [{ text: seg.text.trim(), from: seg.offsets.from, to: seg.offsets.to }];
  }
  const units: Unit[] = [];
  let pos = 0;
  for (const w of words) {
    const wt = w.text.trim();
    if (wt === "") continue;
    const idx = seg.text.indexOf(wt, pos);
    if (idx < 0) {
      // 本文と一致しない単語は、そのまま並べる（欠落させない）
      units.push({ text: wt, from: w.offsets.from, to: w.offsets.to });
      continue;
    }
    const between = seg.text.slice(pos, idx).trim();
    if (between && units.length > 0) units[units.length - 1]!.text += between;
    units.push({ text: wt, from: w.offsets.from, to: w.offsets.to });
    pos = idx + wt.length;
  }
  const tail = seg.text.slice(pos).trim();
  if (tail && units.length > 0) units[units.length - 1]!.text += tail;
  return units;
}

function toCues(units: Unit[], maxMs: number, maxChars: number): Cue[] {
  const cues: Cue[] = [];
  let cur: Unit[] = [];
  const flush = () => {
    if (cur.length === 0) return;
    cues.push({ from: cur[0]!.from, to: cur[cur.length - 1]!.to, text: cur.map((u) => u.text).join("") });
    cur = [];
  };
  for (let i = 0; i < units.length; i++) {
    const u = units[i]!;
    cur.push(u);
    const next = units[i + 1];
    const gap = next ? next.from - u.to : Infinity;
    const dur = u.to - cur[0]!.from;
    const chars = cur.reduce((n, x) => n + [...x.text].length, 0);
    const over = dur >= maxMs || chars >= maxChars;
    const hardOver = dur >= maxMs * 1.5 || chars >= maxChars * 1.5;
    if (
      SENTENCE_END.test(u.text) ||
      gap >= PAUSE_BREAK_MS ||
      (over && (SOFT_BREAK.test(u.text) || gap >= SOFT_PAUSE_MS)) ||
      hardOver
    ) {
      flush();
    }
  }
  flush();
  return cues;
}

function ts(ms: number): string {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = Math.floor(ms % 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`;
}

const [input, maxSecArg, maxCharsArg] = process.argv.slice(2);
if (!input) {
  console.error("usage: bun ojf2srt.ts <input.json> [maxSec=10] [maxChars=40]");
  process.exit(1);
}
const maxMs = Number(maxSecArg ?? 10) * 1000;
const maxChars = Number(maxCharsArg ?? 40);
const json = JSON.parse(await Bun.file(input).text()) as { transcription: Segment[] };

// スライスをまたいで字幕をつなげない（スライス境界＝VAD が見つけた無音）
const cues = json.transcription
  .filter((seg) => seg.text.trim() !== "")
  .flatMap((seg) => toCues(toUnits(seg), maxMs, maxChars));
// 字幕が無いときは何も出さない（0 バイトの SRT が「音声なし」を表す）
if (cues.length > 0) {
  console.log(cues.map((c, i) => `${i + 1}\n${ts(c.from)} --> ${ts(c.to)}\n${c.text}\n`).join("\n"));
}
