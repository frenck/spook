import {
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type YAMLMap,
} from "yaml";
import {
  conditionKeys,
  stepKeys,
  triggerKeys,
} from "../../automations/step-keys.ts";
import type { CompletionSource } from "../../completion/source.ts";
import { partSlot, type PartSlot } from "../../dashboards/card-first/slot.ts";
import {
  targetSlot,
  type TargetSlot,
} from "../../target-insertion/target-slot.ts";
import { configurationSyntaxFixes } from "../../validation/modern-syntax.ts";
import { missingQuotes } from "../write.ts";
import { copiedYaml, inner, withoutKey, type Copied } from "./copied.ts";

type Source = Pick<CompletionSource, "text" | "kind">;
export type Paste = { start: number; end: number; text: string };

// These hold the rows of one kind. Copied along, they are one level too many.
const wrappers = {
  action: ["action", "actions"],
  trigger: ["trigger", "triggers"],
  condition: ["condition", "conditions"],
};

function fits(kind: TargetSlot["kind"], row: YAMLMap) {
  const has = (keys: string[]) =>
    row.items.some(
      ({ key }) => isScalar(key) && keys.includes(String(key.value)),
    );
  if (kind === "trigger") return has(triggerKeys);
  if (has(triggerKeys)) return false;
  return has(kind === "action" ? stepKeys : conditionKeys);
}

// Rows of a list, from a list, a single row or the section around them.
function listRows(
  { text, root }: Copied,
  wrappers: string[],
  fitting: (row: YAMLMap) => boolean,
) {
  if (isMap(root) && root.items.length === 1) {
    const [{ key, value }] = root.items;
    const wrapper = isScalar(key) && wrappers.includes(String(key.value));
    if (wrapper && isSeq(value) && !value.flow && value.range) {
      const rows = value.items.filter((row) => isMap(row));
      if (rows.length !== value.items.length) return;
      return rows.every(fitting) ? inner(text, value) : undefined;
    }
  }
  if (Array.isArray(root)) return root.every(fitting) ? text : undefined;
  if (!fitting(root)) return;

  // A single row without its dash. Comments above it stay above it.
  const start = root.range![0];
  const row = text.slice(start).replace(/\n(?=[^\n])/g, "\n  ");
  return text.slice(0, start) + "- " + row;
}

const sections = {
  action: "actions",
  trigger: "triggers",
  condition: "conditions",
};

function modern(text: string, domain: "automation" | "script") {
  const fixes = configurationSyntaxFixes(
    { version: 0, getText: () => text },
    domain,
  );
  const changes = fixes
    .flatMap((fix) => fix.changes)
    .sort((a, b) => b.start - a.start);
  for (const change of changes)
    text = text.slice(0, change.start) + change.text + text.slice(change.end);
  return text;
}

// Old names only have a meaning in their section, so read the rows in one.
function modernRows(rows: string, kind: TargetSlot["kind"]) {
  const header = "- " + sections[kind] + ":\n";
  const text = header + rows.replace(/^(?=.)/gm, "    ");
  return modern(text, "automation").slice(header.length).replace(/^ {4}/gm, "");
}

const automationKeys = [
  ["trigger", "triggers"],
  ["action", "actions"],
];

// A whole automation or script, for a draft that is replaced as a whole. The
// copy can come from a list of automations, or be named like in scripts.yaml.
function wholeDraft(
  { text, root }: Copied,
  kind: "automation" | "script",
): string | undefined {
  let body: string | undefined;
  if (Array.isArray(root)) {
    if (kind === "automation" && root.length === 1 && text.startsWith("- "))
      body = text.slice(2).replace(/^ {2}/gm, "");
  } else if (kind === "script" && root.items.length === 1) {
    const [{ value }] = root.items;
    if (isMap(value) && !value.flow && value.has("sequence"))
      body = inner(text, value);
  }
  if (body !== undefined) {
    const copied = copiedYaml(body);
    return copied && !Array.isArray(copied.root)
      ? wholeDraft(copied, kind)
      : undefined;
  }
  if (Array.isArray(root)) return;

  const complete =
    root.has("use_blueprint") ||
    (kind === "script"
      ? root.has("sequence")
      : automationKeys.every((names) => names.some((name) => root.has(name))));
  if (!complete) return;
  // Spook keeps the ID of a draft itself.
  return modern(withoutKey(text, root, "id"), kind) + "\n";
}

// Text over several lines, like a template below a >, can hold anything.
function insideText(text: string, offset: number) {
  const marker = "spook_marker";
  let found = false;
  const probe = text.slice(0, offset) + marker + text.slice(offset);
  visit(parseDocument(probe, { stringKeys: true, logLevel: "error" }), {
    Scalar(_, node) {
      if (node.type === "PLAIN" || !String(node.value).includes(marker)) return;
      found = true;
      return visit.BREAK;
    },
  });
  return found;
}

type Slot = { start: number; end: number; prefix: string; indent: string };

// Where a row fits on this empty line. Try the cursor first, and otherwise the
// levels of the lines above it, the deepest one first.
function emptyRow<T extends Slot>(
  text: string,
  offset: number,
  slotAt: (text: string, offset: number) => T | undefined,
) {
  const here = slotAt(text, offset);
  if (here) return { slot: here, end: here.end };

  const start = text.lastIndexOf("\n", offset - 1) + 1;
  const newline = text.indexOf("\n", offset);
  const end = newline < 0 ? text.length : newline;
  if (!/^ *(?:- *)?\r?$/.test(text.slice(start, end))) return;
  if (insideText(text, offset)) return;

  const above = text.slice(0, start).trimEnd().split("\n");
  const levels = new Set<number>();
  for (let line = above.length - 1; line >= 0; line--) {
    const indent = above[line].search(/[^ ]/);
    if (indent < 0) continue;
    if (/:\s*(?:#.*)?$/.test(above[line])) levels.add(indent + 2);
    levels.add(indent);
    if (!indent) break;
  }
  for (const level of levels) {
    const lead = " ".repeat(level);
    const slot = slotAt(
      text.slice(0, start) + lead + text.slice(end),
      start + level,
    );
    // Its start counts the indentation that is not there yet.
    if (slot) return { slot: { ...slot, start, prefix: lead }, end };
  }
}

function dashboardRows({ text, root }: Copied, kind: PartSlot["kind"]) {
  const lists = { view: "views", section: "sections", card: "cards" };
  const fitting = (row: YAMLMap) => {
    const type = row.get("type");
    const typed = typeof type === "string";
    if (kind === "card") return typed && !row.has("sections");
    if (kind === "section")
      return row.has("cards") && (!row.has("type") || type === "grid");
    return ["cards", "sections", "strategy"].some((key) => row.has(key));
  };
  return listRows({ text, root }, [lists[kind]], fitting);
}

// The rows as they have to be in this slot, below each other.
function placed(
  { slot, end }: { slot: Slot; end: number },
  rows: string,
): Paste {
  const lines = rows
    .split("\n")
    .map((line, index) => (index && line ? slot.indent + line : line));
  return { start: slot.start, end, text: slot.prefix + lines.join("\n") };
}

// The copied YAML as it has to be at the cursor. Nothing when an ordinary
// paste already gives that, or when it is not clear where the copy belongs.
export function pastedYaml(
  source: Source,
  range: { start: number; end: number },
  clipboard: string,
  // In a file, quotes would make another value of it.
  quotes = false,
): Paste | undefined {
  const { text, kind } = source;
  if (!kind || kind === "scene") return;
  if (!/^\s*(?:```|#|- |[\w"']+ *:)/.test(clipboard)) return;
  const copied = copiedYaml(clipboard);
  if (!copied) return;

  const { start, end } = range;
  let paste: Paste | undefined;
  if (kind === "dashboard") {
    if (start !== end) return;
    const found = emptyRow(text, start, (text, cursor) => {
      const slot = partSlot(text, cursor);
      return slot && !slot.words ? { ...slot, prefix: "" } : undefined;
    });
    const rows = found && dashboardRows(copied, found.slot.kind);
    if (rows) paste = placed(found, rows);
  } else if (!text.slice(0, start).trim() && !text.slice(end).trim()) {
    const draft = wholeDraft(copied, kind);
    if (draft) paste = { start: 0, end: text.length, text: draft };
  } else if (start === end) {
    const found = emptyRow(text, start, (text, cursor) =>
      targetSlot({ ...source, text, start: 0 } as CompletionSource, cursor),
    );
    if (!found) return;
    const { kind: list } = found.slot;
    const rows = listRows(copied, wrappers[list], (row) => fits(list, row));
    if (rows) paste = placed(found, modernRows(rows, list));
  }
  if (!paste) return;

  const result =
    text.slice(0, paste.start) + paste.text + text.slice(paste.end);
  const ordinary = text.slice(0, start) + clipboard + text.slice(end);
  if (result.trimEnd() === ordinary.trimEnd()) return;
  if (!quotes) return paste;

  const from = paste.start;
  const words = missingQuotes(result, from, from + paste.text.length);
  for (const word of words.reverse())
    paste.text =
      paste.text.slice(0, word.start - from) +
      word.text +
      paste.text.slice(word.end - from);
  return paste;
}
