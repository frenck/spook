import {
  isMap,
  isNode,
  isScalar,
  isSeq,
  type Node,
  parseDocument,
  visit,
} from "yaml";

import type { DocumentKind } from "../drafts/draft.ts";
import { dashboardOutline } from "../navigation/dashboard-outline.ts";
import { flowOutline } from "../navigation/flow-outline.ts";
import type { OutlineItem } from "../navigation/outline-item.ts";

type Path = (string | number)[];
type Target = { path: Path; start: number; end: number; matches?: boolean };

function root(text: string) {
  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    keepSourceTokens: true,
  });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) return;
  let alias = false;
  visit(doc, {
    Alias() {
      alias = true;
      return visit.BREAK;
    },
  });
  if (
    !alias &&
    !doc.contents.has("strategy") &&
    !doc.contents.has("use_blueprint")
  )
    return doc.contents;
}

// The outline knows which rows have UI counterparts. Walk the actual YAML
// tree for their paths because skipped rows still count towards list indexes.
function targets(
  text: string,
  node: Node,
  starts: Set<number>,
  path: Path,
  result: Target[],
  dash?: number,
) {
  if (!node.range) return;
  if (starts.has(node.range[0])) {
    let end = node.range[1];
    while (end > node.range[0] && /\s/.test(text[end - 1])) end--;
    result.push({ path, start: dash ?? node.range[0], end });
  }
  if (isMap(node)) {
    for (const { key, value } of node.items)
      if (isScalar(key) && typeof key.value === "string" && isNode(value))
        targets(text, value, starts, [...path, key.value], result);
  } else if (isSeq(node)) {
    for (const [index, entry] of node.items.entries()) {
      if (!isNode(entry)) continue;
      const token =
        node.srcToken?.type === "block-seq"
          ? node.srcToken.items[index]?.start.find(
              (part) => part.type === "seq-item-ind",
            )
          : undefined;
      targets(text, entry, starts, [...path, index], result, token?.offset);
    }
  }
}

function identity(node: unknown) {
  if (!isMap(node)) return;
  const keys = [
    "path",
    "title",
    "type",
    "entity",
    "entity_id",
    "id",
    "alias",
    "trigger",
    "platform",
    "condition",
    "action",
    "service",
    "device_id",
  ];
  const values = keys.flatMap((key) => {
    const value = node.get(key);
    return typeof value === "string" ? [[key, value]] : [];
  });
  // An unlabelled if can still be matched by its unchanged predicate.
  // Never identify it by then/else, where the user is editing the steps.
  if (!values.length && node.has("if"))
    return JSON.stringify(["if", node.get("if", true)]);
  return values.length ? JSON.stringify(values) : undefined;
}

// Never assume the nth rendered row still represents the nth draft row.
// An edited list item needs an unambiguous identity at the same position.
function corresponds(local: unknown, saved: unknown, path: Path) {
  for (const key of path) {
    if (typeof key === "number") {
      if (
        !isSeq(local) ||
        !isSeq(saved) ||
        local.items.length !== saved.items.length
      )
        return false;
      const current = local.items[key];
      const original = saved.items[key];
      if (JSON.stringify(local) === JSON.stringify(saved)) return true;
      const id = identity(current);
      if (
        !id ||
        id !== identity(original) ||
        [local, saved].some(
          (seq) =>
            seq.items.filter((item) => identity(item) === id).length !== 1,
        )
      )
        return false;
      local = current;
      saved = original;
    } else {
      if (!isMap(local) || !isMap(saved) || !saved.has(key)) return false;
      local = local.get(key, true);
      saved = saved.get(key, true);
    }
  }
  return (
    JSON.stringify(local) === JSON.stringify(saved) ||
    (!!identity(local) && identity(local) === identity(saved))
  );
}

function outlineTargets(
  text: string,
  local: NonNullable<ReturnType<typeof root>>,
  kind: DocumentKind,
) {
  const starts = new Set<number>();
  function collect(items: OutlineItem[]) {
    for (const item of items) {
      if (item.kind !== "group" && item.kind !== "view") starts.add(item.start);
      collect(item.children);
    }
  }
  collect(kind === "dashboard" ? dashboardOutline(local) : flowOutline(local));
  const result: Target[] = [];
  targets(text, local, starts, [], result);
  return result.reverse();
}

// One index per paired session. Both directions share the same saved revision,
// and edits replace the entire draft index, including negative matches.
export function inspectionIndex(
  doc: { readonly version: number; getText(): string },
  savedText: string,
  kind: DocumentKind,
) {
  let saved: ReturnType<typeof root> | null;
  let version: number | undefined;
  let text = "";
  let local: ReturnType<typeof root>;
  let items: Target[] = [];

  function refresh() {
    if (version === doc.version) return;
    text = doc.getText();
    local = root(text);
    items = local ? outlineTargets(text, local, kind) : [];
    version = doc.version;
  }

  function match(accept: (item: Target) => boolean) {
    const target = items.find(accept);
    if (!target || text === savedText) return target;
    if (saved === undefined) saved = root(savedText) ?? null;
    target.matches ??= corresponds(local, saved, target.path);
    if (target.matches) return target;
  }

  return {
    pathAt(offset: number): Path {
      refresh();
      if (!Number.isInteger(offset) || offset < 0 || offset > text.length)
        return [];
      const line = text.lastIndexOf("\n", offset - 1) + 1;
      let first = line;
      while (text[first] === " " || text[first] === "\t") first++;
      return (
        match(
          ({ start, end }) => offset <= end && Math.max(offset, first) >= start,
        )?.path ?? []
      );
    },
    rangeFor(path: Path) {
      refresh();
      const target = match(
        (item) =>
          path.length === item.path.length &&
          item.path.every((part, index) => part === path[index]),
      );
      if (target) return { start: target.start, end: target.end };
    },
  };
}
