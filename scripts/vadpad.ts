// vadpad.ts — CrispASR の --vad-export-raw 出力（VAD 区間 JSON）の開始位置を補正する。
//
// 背景: Silero VAD は発話の立ち上がり（特に小声の冒頭）を検出しそこねることがあり、
// CLI の -vp（speech pad）は cohere_v2 のこの経路では効かなかった。
// そこで区間の開始位置だけを前に広げてから --vad-import で読み込ませる。
//
// 規則:
//   1. 各区間の開始を最大 PAD_MS 前に広げる。ただし直前の区間の終わりとの
//      間隔の半分までにとどめる（区間同士を重ねない＝同じ発話を二重に認識しない）。
//   2. 最初の区間が LEAD_MS 以内に始まるなら、開始を 0 にする。
//   終わり（end / t1_cs）は変更しない。
//
// 使い方: bun vadpad.ts <in.json> > <out.json>

export type VadSlice = {
  start: number;
  end: number;
  t0_cs: number;
  t1_cs: number;
};

export const PAD_MS = 300;
export const LEAD_MS = 2000;

export function padSlices(
  slices: VadSlice[],
  sampleRate: number,
  padMs = PAD_MS,
  leadMs = LEAD_MS,
): VadSlice[] {
  const pad = Math.round((padMs / 1000) * sampleRate);
  const lead = Math.round((leadMs / 1000) * sampleRate);
  return slices.map((s, i) => {
    const prevEnd = i === 0 ? 0 : slices[i - 1]!.end;
    let start = Math.max(
      s.start - pad,
      prevEnd + Math.floor((s.start - prevEnd) / 2),
    );
    if (i === 0 && start < lead) start = 0;
    start = Math.min(start, s.start); // 後ろにずらすことはしない
    return { ...s, start, t0_cs: Math.floor((start * 100) / sampleRate) };
  });
}

if (import.meta.main) {
  const input = process.argv[2];
  if (!input) {
    console.error("usage: bun vadpad.ts <in.json> > <out.json>");
    process.exit(1);
  }
  const doc = JSON.parse(await Bun.file(input).text());
  const vad = doc.crispasr_vad;
  if (
    !vad ||
    !Array.isArray(vad.slices) ||
    typeof vad.sample_rate !== "number"
  ) {
    console.error(`vadpad: ${input} は crispasr_vad 形式ではありません`);
    process.exit(1);
  }
  vad.slices = padSlices(vad.slices, vad.sample_rate);
  console.log(JSON.stringify(doc, null, 2));
}
