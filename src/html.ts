/** Markup that is already safe. Only the `html` tag creates it. */
class Html {
  constructor(private readonly markup: string) {}
  toString() {
    return this.markup;
  }
}
export type { Html };

const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escapes text for element content and for quoted attribute values. */
export function esc(text: string) {
  return text.replace(/[&<>"']/g, (char) => entities[char]!);
}

type Value = Html | Html[] | string | number;

const render = (value: Value): string => {
  if (value instanceof Html) return value.toString();
  if (Array.isArray(value)) return value.map(render).join("");
  return esc(String(value));
};

/** Builds markup, escaping every interpolated value. Attribute values must be quoted. */
export function html(strings: TemplateStringsArray, ...values: Value[]) {
  // String.raw only interleaves here: it is handed the cooked strings
  return new Html(String.raw({ raw: strings }, ...values.map(render)));
}
