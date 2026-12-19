import { isMap, isScalar, parseDocument, type YAMLMap } from "yaml";
import { displayName } from "../../connection/home.ts";
import { newConfig } from "./create.ts";
import { parseDraft, render, type DocumentKind } from "./draft.ts";
import { editsBetween } from "./merge-plan.ts";

type Starter = { text: string; start: number; end: number; label: string };
type Edit = { start: number; end: number; text: string };

function copyLabel(name: string, kind: DocumentKind) {
  const base = displayName(name, "")
    .replace(/[\\/:*?"<>|#%]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^\.+/, "")
    .trim();
  return (base || "New " + kind) + " copy";
}

function unsafe() {
  return new Error(
    "Cannot duplicate this YAML safely. Check the alias and initial_state fields.",
  );
}

function mapping(text: string) {
  const root = parseDocument(text, { stringKeys: true }).contents;
  if (!isMap(root) || root.tag || root.anchor || root.has("<<")) throw unsafe();
  return root;
}

function aliasSpan(root: YAMLMap, text: string) {
  const alias = root.get("alias", true);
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
    const label = "New " + kind;
    const config = newConfig(kind, label);
    if (kind === "automation") config.initial_state = false;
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
  const oldName =
    typeof original.alias === "string" ? original.alias : source.name;
  let name = oldName + " copy";
  const edits: Edit[] = [];
  const missing: string[] = [];
  if (root.has("alias")) {
    const { end, block } = aliasSpan(root, text);
    // Keep trailing line breaks dictated by the block's chomping indicator.
    if (block) name = oldName.replace(/\s*$/, " copy$&");
    edits.push({ start: end, end, text: " copy" });
  } else missing.push("alias: " + JSON.stringify(name));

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
  const { start, end } = aliasSpan(mapping(text), text);
  return { text, start, end, label: copyLabel(oldName, kind) };
}
