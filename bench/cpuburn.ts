// 使い方: bun bench/cpuburn.ts <ラウンド数> <1ラウンドの秒数>
// 全コアで固定時間だけ整数演算を回し、ラウンドごとのスループットを出す
const rounds = Number(Bun.argv[2] ?? 10);
const sec = Number(Bun.argv[3] ?? 30);
const n = navigator.hardwareConcurrency;
const code = `
self.onmessage = (e) => {
  const end = performance.now() + e.data * 1000;
  let x = 1, count = 0;
  while (performance.now() < end) {
    for (let i = 0; i < 100000; i++) x = (Math.imul(x, 1103515245) + 12345) | 0;
    count += 100000;
  }
  postMessage(count);
};`;
const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
const workers = Array.from({ length: n }, () => new Worker(url));

async function limit(): Promise<string> {
  try {
    const out = await Bun.$`pmset -g therm`.text();
    return out.match(/CPU_Speed_Limit\s*=\s*(\d+)/)?.[1] ?? "-";
  } catch {
    return "-";
  }
}

for (let r = 1; r <= rounds; r++) {
  const counts = await Promise.all(
    workers.map(
      (w) =>
        new Promise<number>((res) => {
          w.onmessage = (e) => res(e.data as number);
          w.postMessage(sec);
        }),
    ),
  );
  const total = counts.reduce((a, b) => a + b, 0);
  console.log(
    `${new Date().toTimeString().slice(0, 8)} round ${r} | ${(total / sec / 1e6).toFixed(0)} Mops/s | CPU_Speed_Limit ${await limit()}`,
  );
}
workers.forEach((w) => w.terminate());
