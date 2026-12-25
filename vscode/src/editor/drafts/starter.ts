import { isMap, isScalar, parseDocument, type YAMLMap } from "yaml";

import { displayName } from "../../connection/home.ts";
import { t } from "../../i18n.ts";
import { newConfig } from "./create.ts";
import { type DocumentKind, parseDraft, render } from "./draft.ts";
import { editsBetween } from "./merge-plan.ts";

type Starter = { text: string; start: number; end: number; label: string };
type Edit = { start: number; end: number; text: string };

function newLabel(kind: DocumentKind) {
  switch (kind) {
    case "automation":
      return t("New automation");
    case "script":
      return t("New script");
    case "scene":
      return t("New scene");
    case "dashboard":
      return t("New dashboard");
  }
}

function copyLabel(name: string, kind: DocumentKind) {
  const base = displayName(name, "")
    .replace(/[\\/:*?"<>|#%]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^\.+/, "")
    .trim();
  return (base || newLabel(kind)) + " " + t("copy");
}

function unsafe() {
  return new Error(
    t(
      "Cannot duplicate this YAML safely. Check the name, alias or initial_state fields.",
    ),
  );
}

function mapping(text: string) {
  const root = parseDocument(text, { stringKeys: true }).contents;
  if (!isMap(root) || root.tag || root.anchor || root.has("<<")) throw unsafe();
  return root;
}

function aliasSpan(root: YAMLMap, text: string, field: string) {
  const alias = root.get(field, true);
  if (
    !isScalar(alias) ||
    !alias.range ||
    alias.tag ||
    alias.anchor ||
    typeof alias.value !== "string"
  )
    throw unsafe();
  const [start, end] = alias.range;
  if (alias.type === "QUOTE_SINGLE" || alias.type === "QUOTE_DOUBLE")
    return { start: start + 1, end: end - 1 };
  if (alias.type === "BLOCK_FOLDED" || alias.type === "BLOCK_LITERAL") {
    const body = text.slice(text.indexOf("\n", start) + 1, end);
    if (!body.trim()) throw unsafe();
    return {
      start: end - body.trimStart().length,
      end: end - (body.length - body.trimEnd().length),
      block: true,
    };
  }
  return { start, end };
}

// Insert missing keys before the first pair without moving YAML directives.
function insertKeys(root: YAMLMap, text: string, keys: string[]): Edit {
  if (!root.range) throw unsafe();
  const start = root.range[0] + (root.flow ? 1 : 0);
  const indent = text.slice(text.lastIndexOf("\n", start - 1) + 1, start);
  if (!root.flow && !/^ *$/.test(indent)) throw unsafe();
  const separator = root.flow
    ? ", "
    : (text.includes("\r\n") ? "\r\n" : "\n") + indent;
  return {
    start,
    end: start,
    text: keys.join(separator) + (root.items.length ? separator : ""),
  };
}

export function starter(
  kind: DocumentKind,
  source?: { text: string; name: string },
): Starter {
  if (!source) {
    const label = newLabel(kind);
    const config = newConfig(kind, label);
    const text = render(config);
    const title = kind === "dashboard" ? "Home" : label;
    const start = text.indexOf(title);
    return { text, start, end: start + title.length, label };
  }

  let { text } = source;
  const original = parseDraft(text, kind);
  if (kind === "dashboard")
    return { text, start: 0, end: 0, label: copyLabel(source.name, kind) };

  const root = mapping(text);
  const field = kind === "scene" ? "name" : "alias";
  const oldName =
    typeof original[field] === "string" ? original[field] : source.name;
  const suffix = " " + t("copy");
  let name = oldName + suffix;
  const edits: Edit[] = [];
  const missing: string[] = [];
  if (root.has(field)) {
    const { end, block } = aliasSpan(root, text, field);
    // Keep trailing line breaks dictated by the block's chomping indicator.
    if (block) name = oldName.replace(/\s*$/, (tail) => suffix + tail);
    edits.push({ start: end, end, text: suffix });
  } else missing.push(field + ": " + JSON.stringify(name));

  if (kind === "automation") {
    if (!root.has("initial_state")) missing.push("initial_state: false");
    else {
      const state = root.get("initial_state", true);
      if (!isScalar(state) || !state.range || state.tag || state.anchor)
        throw unsafe();
      const [start, end] = state.range;
      if (start === end || /[\r\n]/.test(text.slice(start, end)))
        throw unsafe();
      edits.push({ start, end, text: "false" });
    }
  }
  if (missing.length) edits.push(insertKeys(root, text, missing));
  for (const edit of edits.sort((a, b) => b.start - a.start))
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);

  const expected = newConfig(kind, name, original);
  if (editsBetween(parseDraft(text, kind), expected).length) throw unsafe();
  const { start, end } = aliasSpan(mapping(text), text, field);
  return { text, start, end, label: copyLabel(oldName, kind) };
}
