import { expect, test } from "bun:test";
import { join } from "node:path";

// `any` in a type position (annotation, assertion, generic argument, union, array) and innerHTML.
const forbidden = /(?::|\bas|<|\||&)\s*any\b|,\s*any\s*[>\]]|\bany\[\]|\binnerHTML\b/;

test("the pattern catches violations and ignores ordinary words", () => {
  for (const bad of ["x: any", "x as any", "Array<any>", "Record<string, any>", "string | any", "any[]", "el.innerHTML = s"]) {
    expect(bad).toMatch(forbidden);
  }
  for (const good of ["const company: Company", "// handles any file", "x: unknown", "anyOf(list)"]) {
    expect(good).not.toMatch(forbidden);
  }
});

test("src/ and scripts/ have no forbidden patterns", async () => {
  const root = join(import.meta.dir, "..");
  const hits: string[] = [];
  for await (const file of new Bun.Glob("{src,scripts}/**/*.ts").scan({ cwd: root })) {
    const lines = (await Bun.file(join(root, file)).text()).split("\n");
    lines.forEach((line, i) => {
      if (forbidden.test(line)) hits.push(`${file}:${i + 1}: ${line.trim()}`);
    });
  }
  expect(hits).toEqual([]);
});
