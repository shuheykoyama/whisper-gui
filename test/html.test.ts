import { expect, test } from "bun:test";
import { html } from "../src/html.ts";

const render = (markup: ReturnType<typeof html>) => markup.toString();

test("escapes text so that markup in a file name stays text", () => {
  expect(render(html`<p>${"<script>alert(1)</script>.wav"}</p>`)).toBe(
    "<p>&lt;script&gt;alert(1)&lt;/script&gt;.wav</p>",
  );
});

test("escapes quotes so that a value cannot leave its attribute", () => {
  expect(render(html`<a title="${`"' onmouseover=x &`}">x</a>`)).toBe(
    '<a title="&quot;&#39; onmouseover=x &amp;">x</a>',
  );
});

test("nested fragments and lists are inserted once, without double escaping", () => {
  const items = ["a&b", "<c>"].map((item) => html`<li>${item}</li>`);

  expect(render(html`<ul>${items}</ul>${html`<hr>`}${3}`)).toBe(
    "<ul><li>a&amp;b</li><li>&lt;c&gt;</li></ul><hr>3",
  );
});

test("replacement patterns and backslashes survive", () => {
  expect(render(html`\n${"$& $1 \\n"}`)).toBe("\n$&amp; $1 \\n");
});
