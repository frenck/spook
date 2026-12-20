import { isAlias, isMap, isScalar, parseDocument, visit, YAMLMap } from "yaml";
import { reservedActionFields } from "../completion/action-fields.ts";
import { actionSteps } from "../completion/action-position.ts";
import type { ValidationSection } from "../configuration/sections.ts";
import { scriptCallSites } from "./input-sites.ts";

function column(text: string, offset: number) {
  return offset - text.lastIndexOf("\n", offset - 1) - 1;
}

function insert(
  text: string,
  step: YAMLMap,
  launch: boolean,
  missing: string[],
) {
  const path = launch ? ["data", "variables"] : ["data"];
  let owner = step;
  let start = step.range![1];
  let empty: [number, number] | undefined;
  let indent = column(text, step.range![0]);
  let width = 2;
  const lines: string[] = [];
  for (const key of path) {
    if (lines.length || !owner.has(key)) {
      lines.push(" ".repeat(indent) + key + ":");
      indent += width;
      continue;
    }
    const child = owner.get(key, true);
    if (isScalar(child) && child.range && child.range[0] === child.range[1]) {
      // An unfinished key with no value can accept its first child.
      start = child.range[0];
      indent += width;
      const blank = new YAMLMap(owner.schema);
      owner.set(key, blank);
      owner = blank;
      continue;
    }
    if (isMap(child) && child.flow && child.range && !child.items.length) {
      // Home Assistant often saves an empty data mapping as {}. Expand
      // only a plain inline placeholder, preserving the header comment.
      const [from, to] = child.range;
      if (!/^\{[ \t]*\}$/.test(text.slice(from, to))) return;
      let left = from;
      while (left && /[ \t]/.test(text[left - 1])) left--;
      if (text[left - 1] !== ":") return;
      owner = child;
      empty = [left, to];
      start = to;
      indent += width;
      continue;
    }
    if (!isMap(child) || child.flow || !child.range) return;
    const next = column(text, child.range[0]);
    width = next - indent;
    if (width <= 0) return;
    indent = next;
    start = child.range[1];
    owner = child;
  }
  for (const key of missing) {
    const name = /^(yes|no|true|false|on|off|null)$/i.test(key)
      ? `'${key}'`
      : key;
    lines.push(" ".repeat(indent) + name + ":");
  }

  // Insert before the final line break, after any inline comment.
  if (text[start - 1] === "\n") {
    start--;
    if (text[start - 1] === "\r") start--;
  } else {
    while (start < text.length && !/[\r\n]/.test(text[start])) start++;
  }
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const addition = newline + lines.join(newline);
  if (empty)
    return {
      start: empty[0],
      end: start,
      addition: text.slice(empty[1], start) + addition,
      path,
    };
  return { start, end: start, addition, path };
}

export function scriptInputEdit(
  section: ValidationSection,
  offset: number,
  missing: string[],
) {
  const { text } = section;
  if (
    !missing.length ||
    new Set(missing).size !== missing.length ||
    missing.some((key) => !/^[a-z_][a-z0-9_]*$/i.test(key))
  )
    return;
  const site = scriptCallSites(section).find(
    ({ start, end }) => start <= offset && offset < end,
  );
  if (
    !site ||
    site.fields.some(({ id }) => missing.includes(id)) ||
    (!site.entity && missing.some((key) => reservedActionFields.has(key)))
  )
    return;

  const options = {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error" as const,
  };
  const doc = parseDocument(text, options);
  const root = doc.contents;
  if (doc.errors.length || doc.warnings.length || !isMap(root)) return;
  let unsafe = false;
  visit(doc, {
    Node(_, node) {
      if (
        isAlias(node) ||
        node.tag ||
        node.anchor ||
        (isMap(node) && node.has("<<"))
      ) {
        unsafe = true;
        return visit.BREAK;
      }
    },
  });
  if (unsafe) return;

  const pos = offset - section.start;
  for (const step of actionSteps(root)) {
    const action = step.get(step.has("action") ? "action" : "service", true);
    if (
      !isScalar(action) ||
      !action.range ||
      pos < action.range[0] ||
      pos >= action.range[1]
    )
      continue;
    if (step.flow) return;
    const edit = insert(text, step, !!site.entity, missing);
    if (!edit) return;
    const { start, end, addition, path } = edit;
    // Keep block scalar values and all surrounding steps intact.
    const updated = parseDocument(
      text.slice(0, start) + addition + text.slice(end),
      options,
    );
    for (const key of missing) step.setIn([...path, key], null);
    if (
      updated.errors.length ||
      updated.warnings.length ||
      JSON.stringify(updated.contents) !== JSON.stringify(root)
    )
      return;
    return {
      start: section.start + start,
      end: section.start + end,
      text: addition,
    };
  }
}
