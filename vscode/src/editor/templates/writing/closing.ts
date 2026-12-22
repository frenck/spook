import type { CompletionSource } from "../../completion/source.ts";
import { templateText } from "../source.ts";

const tag =
  /\{#[\s\S]*?#\}|\{\{[\s\S]*?\}\}|\{%([-+]?)\s*(\w+)((?:"[^"]*"|'[^']*'|[^"'])*?)([-+]?)%\}/g;
const opening =
  /^\{%([-+]?)\s*(if|for|macro|call|filter|set)\b((?:"[^"]*"|'[^']*'|[^"'])*?)([-+]?)%\}$/;

function opens(name: string, rest: string) {
  if (name === "set") return !rest.includes("=");
  return ["if", "for", "macro", "call", "filter"].includes(name);
}

// A line with nothing but the start of a block.
export function startsBlock(line: string) {
  const match = opening.exec(line.trim());
  return !!match && opens(match[2], match[3]);
}

type Open = { name: string; start: number; indent: string };

// The tag that closes the block starting on the line that ends here, unless
// it is there already.
export function closingTag(
  source: Pick<CompletionSource, "text" | "jinja">,
  lineEnd: number,
): string | undefined {
  const { text } = source;
  const lineStart = text.lastIndexOf("\n", lineEnd - 1) + 1;
  const line = text.slice(lineStart, lineEnd);
  const match = opening.exec(line.trim());
  if (!match || !opens(match[2], match[3])) return;

  const scalar = templateText(source, lineEnd);
  // Text in quotes folds its lines, so it has no lines to indent.
  if (!scalar || scalar.yamlQuote) return;
  const { source: template, offsets } = scalar;
  const start = offsets.indexOf(lineStart + line.search(/\S/));
  if (start < 0) return;

  const name = match[2];
  const closing = "{%" + match[1] + " end" + name + " " + match[4] + "%}";
  const stack: Open[] = [];
  for (const found of template.matchAll(tag)) {
    const word = found[2];
    if (!word) continue;
    // Whatever stands in a raw block only looks like a tag.
    if (word === "raw") return;
    const indent = indentAt(template, found.index);
    if (opens(word, found[3])) {
      stack.push({ name: word, start: found.index, indent });
      continue;
    }
    if (!word.startsWith("end")) continue;

    let open = stack.pop();
    while (open && "end" + open.name !== word) {
      if (open.start === start) return closing;
      open = stack.pop();
    }
    if (open?.start !== start) continue;
    // A new block inside another one takes the closing tag of the outer
    // one. The indentation tells whose it was.
    const outer = stack.some((other) => other.name === name);
    return outer && indent !== open.indent ? closing : undefined;
  }
  if (stack.some((open) => open.start === start)) return closing;
}

function indentAt(source: string, at: number) {
  const line = source.lastIndexOf("\n", at - 1) + 1;
  return /^ */.exec(source.slice(line))![0];
}
