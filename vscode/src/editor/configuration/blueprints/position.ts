import {
  blueprintPosition,
  type BlueprintPosition,
} from "../../blueprints/authoring.ts";
import { instances, type BlueprintInstance } from "./inputs.ts";

// Complete the cursor line just enough for the document index to establish
// which instance owns it. The managed provider checks the original line.
function probe(prefix: string, next: string | undefined) {
  if (/^ +[\w-]*$/.test(prefix)) return "spook_probe: null";
  const quote = /(?:^ +- +|: +)(["'])[^"']*$/.exec(prefix)?.[1];
  return quote && next !== quote ? quote : "x";
}

export function localPosition(
  text: string,
  offset: number,
  area?: string,
): { item: BlueprintInstance; position: BlueprintPosition } | undefined {
  if (!text.includes("use_blueprint") || offset < 0 || offset > text.length)
    return;
  const line = text.lastIndexOf("\n", offset - 1) + 1;
  const prefix = text.slice(line, offset);
  const insert = probe(prefix, text[offset]);
  const candidate = text.slice(0, offset) + insert + text.slice(offset);
  const item = instances(candidate, undefined, area).find(
    ({ inputStart, inputEnd }) =>
      inputStart !== undefined &&
      inputEnd !== undefined &&
      inputStart <= offset &&
      offset < inputEnd,
  );
  if (!item) return;

  // Preserve the absolute indentation of all input lines, including list
  // items nested inside package and script mappings.
  let base = text.lastIndexOf("\n", item.bodyStart - 1) + 1;
  while (base > 0) {
    const end = base;
    base = end === 1 ? 0 : text.lastIndexOf("\n", end - 2) + 1;
    const previous = text.slice(base, end).trimEnd();
    if (!previous || previous.trimStart().startsWith("#")) continue;
    // Do not discard an anchor or tag on the instance.
    const header = /^( *(?:- +)?)use_blueprint: *(?:#.*)?$/.exec(previous);
    if (!header) return;
    base += header[1].length;
    break;
  }
  const original = (index: number) =>
    index <= offset ? index : Math.max(offset, index - insert.length);
  const body = text.slice(base, original(item.bodyEnd));
  const position = blueprintPosition(body, offset - base);
  if (
    !position ||
    (position.kind !== "field" && position.kind !== "value") ||
    position.path !== item.path ||
    !item.inputs.has(position.input)
  )
    return;
  position.start += base;
  position.end += base;
  if (position.kind === "value" && position.block) position.block.start += base;

  // The path, input keys and block ends may all follow the cursor.
  for (const span of [item, item.missingInputSpan, ...item.inputs.values()]) {
    span.start = original(span.start);
    span.end = original(span.end);
  }
  item.bodyEnd = original(item.bodyEnd);
  if (item.inputEnd !== undefined) item.inputEnd = original(item.inputEnd);
  return { item, position };
}
