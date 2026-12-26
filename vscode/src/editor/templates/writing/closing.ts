import type { CompletionSource } from "../../completion/source.ts";
import { lineStart } from "../../yaml/lines.ts";
import { templateAround } from "../source.ts";
import { everyTag } from "../tags.ts";
import { type BlockTag, setsAtOnce, statements } from "./blocks.ts";

// The blocks that people write all the time.
const closed = new Set(["if", "for", "macro", "call", "filter", "set"]);

const opens = (tag: BlockTag) => closed.has(tag.name) && !setsAtOnce(tag);

// The start of a block, on a line that begins with it and ends with a tag. Not
// when another block is still open there too: that one would need closing first.
function opening(line: string) {
  const last = [...everyTag(line)].at(-1);
  if (last?.kind !== "statement" || !last.finished || last.end < line.length)
    return;

  const open: BlockTag[] = [];
  for (const tag of statements(line)) {
    if (opens(tag)) open.push(tag);
    else if (tag.name === "end" + open.at(-1)?.name) open.pop();
  }
  if (open.length === 1 && open[0].start === 0) return open[0];
}

// A line with nothing but the start of a block.
export const startsBlock = (line: string) => !!opening(line.trim());

type OpenBlock = { name: string; start: number; indent: number };

// The tag that closes the block starting on the line that ends here, unless
// it is there already.
export function closingTag(
  source: Pick<CompletionSource, "text" | "jinja">,
  lineEnd: number,
): string | undefined {
  const { text } = source;
  const lineOffset = lineStart(text, lineEnd);
  const line = text.slice(lineOffset, lineEnd);
  const written = line.trim();
  const name = opening(written)?.name;
  if (!name) return;

  const scalar = templateAround(source, lineEnd);
  // Text in quotes folds its lines, so it has no lines to indent.
  if (!scalar || scalar.yamlQuote) return;
  const { source: template, offsets } = scalar;
  const start = offsets.indexOf(lineOffset + line.search(/\S/));
  if (start < 0) return;

  const sign = (at: number) => (/[-+]/.test(written[at]) ? written[at] : "");
  const before = sign(2);
  const after = sign(written.length - 3);
  const closing = `{%${before} end${name} ${after}%}`;
  const stack: OpenBlock[] = [];
  for (const found of statements(template)) {
    const word = found.name;
    if (word === "raw" || word === "endraw") continue;
    const indent = indentAt(template, found.start);
    if (opens(found)) {
      stack.push({ name: word, start: found.start, indent });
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
  const line = lineStart(source, at);
  return source.slice(line).search(/[^ ]|$/);
}
