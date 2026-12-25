import {
  isMap,
  isSeq,
  parseDocument,
  visit,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";
import { parseDraft } from "../../drafts/draft.ts";
import { dashboardOutline } from "../../navigation/dashboard-outline.ts";
import type { OutlineItem } from "../../navigation/outline-item.ts";
import { isWrittenOut } from "../reference-source.ts";
import { lineStart } from "../../yaml/lines.ts";

export type Operation = "duplicate" | "up" | "down" | "copy";

function cardStarts(items: OutlineItem[], starts = new Set<number>()) {
  for (const item of items) {
    if (item.kind === "card") starts.add(item.start);
    cardStarts(item.children, starts);
  }
  return starts;
}

function lineEnd(text: string, offset: number) {
  const lf = text.indexOf("\n", offset);
  if (lf === -1) return text.length;
  return text[lf - 1] === "\r" ? lf - 1 : lf;
}

// Move complete lines, keeping the separator (and final newline) in place.
// The YAML range starts after the dash and can omit trailing comments.
// `units` in live-preview/places.ts does the same for a whole list. That one
// also needs the blank lines, and only gets the short kind of line breaks.
export function span(text: string, list: YAMLSeq, index: number) {
  const map = list.items[index];
  if (!isMap(map) || !map.range || typeof map.get("type") !== "string") return;
  const [key, limit] = map.range;
  if (list.flow) {
    if (!map.flow || text.slice(key, limit).includes("\n")) return;
    return {
      start: key,
      end: limit,
      key,
      raw: text.slice(key, limit),
      yaml: () => text.slice(key, limit),
    };
  }
  const token = list.srcToken;
  if (token?.type !== "block-seq") return;
  const dash = token.items[index].start.find((t) => t.type === "seq-item-ind");
  if (!dash) return;
  const indent = " ".repeat(dash.indent);
  const line = dash.offset - dash.indent;
  if (
    text.slice(line, dash.offset) !== indent ||
    !/^ +$/.test(text.slice(dash.offset + 1, key))
  )
    return;
  let start = line;
  while (start > 0) {
    const prev = lineStart(text, start - 1);
    if (!text.startsWith(indent + "#", prev)) break;
    start = prev;
  }
  let end = lineEnd(text, limit - 1);
  while (end < text.length) {
    const next = text.indexOf("\n", end) + 1;
    if (!text.startsWith(indent + " ", next) || !/^ +#/.test(text.slice(next)))
      break;
    end = lineEnd(text, next);
  }
  function yaml() {
    const before = text
      .slice(start, line)
      .split("\n")
      .map((row) => row.slice(indent.length))
      .join("\n");
    return (
      before +
      text
        .slice(key, end)
        .split("\n")
        .map((row, i) =>
          i ? row.replace(/^ +/, (spaces) => spaces.slice(key - line)) : row,
        )
        .join("\n") +
      (end === text.length ? "" : text.slice(end, text.indexOf("\n", end) + 1))
    );
  }
  return { start, end, key, raw: text.slice(start, end), yaml };
}

export function matchesDashboardYaml(text: string, expected: unknown) {
  try {
    return (
      JSON.stringify(parseDraft(text, "dashboard")) === JSON.stringify(expected)
    );
  } catch {
    return false;
  }
}

export function viewLayout(view: YAMLMap) {
  return (
    view.get("type") ??
    (view.get("panel") === true
      ? "panel"
      : view.has("sections") || !view.has("cards")
        ? "sections"
        : "masonry")
  );
}

export function cardAt(text: string, offset: number) {
  const doc = parseDocument(text, {
    stringKeys: true,
    keepSourceTokens: true,
    logLevel: "error",
    prettyErrors: false,
  });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) return;
  if (!isWrittenOut(doc, { orMerged: true })) return;

  const starts = cardStarts(dashboardOutline(doc.contents));
  let found:
    | {
        list: YAMLSeq;
        index: number;
        card: YAMLMap;
        block: NonNullable<ReturnType<typeof span>>;
      }
    | undefined;
  visit(doc, (index, node, path) => {
    if (!isMap(node) || !node.range || !starts.has(node.range[0])) return;
    const list = path.at(-1);
    if (offset >= node.range[0] && offset < node.range[1]) found = undefined;
    if (!isSeq(list) || typeof index !== "number") return;
    const block = span(text, list, index);
    if (block && offset >= block.start && offset <= block.end)
      found = { list, index, card: node, block };
  });
  if (!found) return;
  const { list, index, card, block } = found;
  const previous = span(text, list, index - 1);
  const next = span(text, list, index + 1);
  const separator = list.flow ? /^\s*,\s*$/ : /^\s+$/;
  const views = doc.contents.get("views", true);
  const panel =
    isSeq(views) &&
    views.items.some(
      (view) =>
        isMap(view) &&
        view.get("cards") === list &&
        viewLayout(view) === "panel",
    );
  const operations: Operation[] = panel ? [] : ["duplicate"];
  if (previous && separator.test(text.slice(previous.end, block.start)))
    operations.push("up");
  if (next && separator.test(text.slice(block.end, next.start)))
    operations.push("down");
  operations.push("copy");

  function edit(operation: Exclude<Operation, "copy">) {
    if (!operations.includes(operation)) return;
    const duplicate = operation === "duplicate";
    const left = operation === "up" ? previous! : block;
    const right = operation === "down" ? next! : block;
    const gap = duplicate
      ? list.flow
        ? ", "
        : text.includes("\r\n")
          ? "\r\n"
          : "\n"
      : text.slice(left.end, right.start);
    const replacement = right.raw + gap + left.raw;
    const result =
      text.slice(0, left.start) + replacement + text.slice(right.end);
    // Compare the entire edited document with the intended tree operation.
    // In particular, moving a block scalar to EOF can change its value.
    const original = list.items;
    list.items = original.slice();
    if (duplicate) list.items.splice(index + 1, 0, card);
    else {
      const other = operation === "up" ? index - 1 : index + 1;
      list.items[index] = original[other];
      list.items[other] = card;
    }
    const expected = doc.toJS({ maxAliasCount: 0 });
    list.items = original;
    if (!matchesDashboardYaml(result, expected)) return;
    const cursor =
      left.start +
      (operation === "up" ? 0 : right.raw.length + gap.length) +
      block.key -
      block.start;
    return { start: left.start, end: right.end, text: replacement, cursor };
  }

  return {
    doc,
    list,
    index,
    card,
    block,
    operations,
    edit,
    copy: () => {
      const yaml = block.yaml();
      if (matchesDashboardYaml(yaml, card.toJS(doc))) return yaml;
    },
  };
}
