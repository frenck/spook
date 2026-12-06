/** What X-ray says in a sentence wraps: it is never cut off. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const components = join(import.meta.dirname, "../src/components/xray");
const assets = join(import.meta.dirname, "../src/assets");
const strings = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      "../../../custom_components/spook/translations/en.json",
    ),
    "utf8",
  ),
).config_panel;

/** The English of a key, like `xray.connections.floor.home`. */
const english = (key: string): unknown =>
  key
    .split(".")
    .reduce<unknown>(
      (found, part) =>
        found && typeof found === "object"
          ? (found as Record<string, unknown>)[part]
          : undefined,
      strings,
    );

const isSentence = (text: unknown) =>
  typeof text === "string" && /[.!?]$|[.!?] /.test(text.trim());

// A name may be cut off: its whole is one hover or one tap away. A
// sentence never is.

/** The classes X-ray's own CSS cuts text off with: a clamp or an ellipsis. */
const cuttingClasses = () => {
  const found = new Set<string>();
  for (const file of readdirSync(assets)) {
    if (!file.startsWith("xray") || !file.endsWith(".css")) {
      continue;
    }
    const css = readFileSync(join(assets, file), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (/line-clamp|text-overflow:\s*ellipsis/.test(body!)) {
        for (const [, name] of selector!.matchAll(/\.([\w-]+)/g)) {
          found.add(name!);
        }
      }
    }
  }
  return [...found];
};

// What cuts its text off: Tailwind's classes, and the ones of xray*.css.
const CUTS = new RegExp(
  `(?<![\\w-])(truncate|line-clamp-\\d|${cuttingClasses().join("|")})(?![\\w-])`,
);

/** Every element that cuts its text off, with what it holds. */
const cutOff = (source: string) => {
  const found: string[] = [];
  // A quoted attribute may hold a ">", like `v-if="count > 0"`.
  const opening = /<([A-Za-z][\w-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*?)>/g;
  for (const tag of source.matchAll(opening)) {
    const [whole, name, attributes] = tag;
    if (!CUTS.test(attributes!) || whole.endsWith("/>")) {
      continue;
    }

    // Up to its own closing tag, past the ones of the same name inside.
    // `matchAll` starts where `lastIndex` says.
    let depth = 1;
    const nested = new RegExp(
      `<(/?)${name}\\b(?:[^>"']|"[^"]*"|'[^']*')*?(/?)>`,
      "g",
    );
    nested.lastIndex = tag.index! + whole.length;
    let end = source.length;
    for (const next of source.matchAll(nested)) {
      if (next[2]) {
        continue;
      }
      depth += next[1] ? -1 : 1;
      if (depth === 0) {
        end = next.index!;
        break;
      }
    }
    found.push(source.slice(tag.index! + whole.length, end));
  }
  return found;
};

/** Why what an element holds reads as a sentence, if it does. */
const sentence = (held: string) => {
  for (const [, key] of held.matchAll(/\bt\(\s*["'`]([\w.]+)["'`]/g)) {
    if (isSentence(english(key!))) {
      return `the sentence ${key}`;
    }
  }
  const builder = held.match(/\b\w+(Words|Text)\(/);
  if (builder) {
    return `what ${builder[0]}) says`;
  }
  const said = held.match(/\b[\w.]*\b(say|share)\b/);
  return said ? said[0] : undefined;
};

describe("what X-ray says", () => {
  const files = readdirSync(components).filter((file) => file.endsWith(".vue"));

  it("cuts no sentence off", () => {
    const cut: string[] = [];
    for (const file of files) {
      const source = readFileSync(join(components, file), "utf8");
      for (const held of cutOff(source)) {
        const why = sentence(held);
        if (why) {
          cut.push(`${file}: ${why}`);
        }
      }
    }
    expect(cut).toEqual([]);
  });

  it('reads past a quoted ">" in an attribute', () => {
    const source =
      '<span v-if="devices.length > 0" class="truncate">{{ crossingWords(crossing) }}</span>';

    expect(cutOff(source).map(sentence)).toEqual(["what crossingWords() says"]);
  });

  it("knows the classes of X-ray's own CSS that cut text off", () => {
    // Without them the test above would miss a clamp in a stylesheet, and
    // pass for that.
    expect(cuttingClasses()).toContain("xray-node-name");
    expect(cuttingClasses()).not.toContain("xray-say");
  });
});
