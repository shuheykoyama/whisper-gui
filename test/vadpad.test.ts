import { expect, test } from "bun:test";
import { padSlices } from "../scripts/vadpad.ts";
const sr = 16000;
test("first slice within 2s starts at 0", () => {
  expect(
    padSlices([{ start: 9760, end: 50000, t0_cs: 61, t1_cs: 312 }], sr)[0]!.start,
  ).toBe(0);
});
test("pads up to 300ms when gap is large", () => {
  const r = padSlices(
    [
      { start: 0, end: 100000, t0_cs: 0, t1_cs: 625 },
      { start: 200000, end: 300000, t0_cs: 1250, t1_cs: 1875 },
    ],
    sr,
  );
  expect(r[1]!.start).toBe(195200);
  expect(r[1]!.t0_cs).toBe(1220);
});
test("never overlaps: capped at half the gap", () => {
  const r = padSlices(
    [
      { start: 0, end: 100000, t0_cs: 0, t1_cs: 625 },
      { start: 102000, end: 300000, t0_cs: 637, t1_cs: 1875 },
    ],
    sr,
  );
  expect(r[1]!.start).toBe(101000);
});
test("contiguous slices unchanged", () => {
  const r = padSlices(
    [
      { start: 0, end: 100000, t0_cs: 0, t1_cs: 625 },
      { start: 100000, end: 300000, t0_cs: 625, t1_cs: 1875 },
    ],
    sr,
  );
  expect(r[1]!.start).toBe(100000);
});
test("t0_cs uses exact integer arithmetic", () => {
  const r = padSlices(
    [
      { start: 0, end: 10, t0_cs: 0, t1_cs: 0 },
      {
        start: 29909 * 160 + 4800,
        end: 29909 * 160 + 99999,
        t0_cs: 0,
        t1_cs: 0,
      },
    ],
    sr,
  );
  expect(r[1]!.t0_cs).toBe(29909);
});
