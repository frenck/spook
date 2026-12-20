import {
  isAlias,
  isMap,
  isScalar,
  parseDocument,
  visit,
  type YAMLMap,
} from "yaml";
import { selectorOptions } from "../completion/action-fields.ts";
import { optionItem } from "../completion/completion-items.ts";
import { selectorConfig } from "../configuration/blueprints/selector.ts";

function block(node: unknown): node is YAMLMap {
  return (
    isMap(node) &&
    !node.flow &&
    !node.tag &&
    !node.anchor &&
    node.items.every(
      ({ key }) =>
        isScalar(key) &&
        !key.tag &&
        !key.anchor &&
        typeof key.value === "string" &&
        key.value !== "<<" &&
        !/\{[{%#]/.test(key.value),
    )
  );
}

export function scriptFieldValues(text: string, offset: number) {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return;
  const line = text.lastIndexOf("\n", offset - 1) + 1;
  const prefix =
    /^( +)(required|advanced|default|example) *: +(["']?)([\w.-]*)$/.exec(
      text.slice(line, offset),
    );
  if (!prefix) return;
  const [, indent, key, quote, partial] = prefix;
  if (quote && text[offset] !== quote) return;
  const start = offset - partial.length - quote.length;
  const end = offset + quote.length;
  const newline = text.indexOf("\n", end);
  if (
    !/^(?:[ \t]+#.*|[ \t]*)\r?$/.test(
      text.slice(end, newline < 0 ? undefined : newline),
    )
  )
    return;

  // Give an empty scalar a real range. An exact match also excludes comments,
  // block scalar contents and values continuing onto a second line.
  const source = text.slice(0, start) + "x" + text.slice(end);
  const doc = parseDocument(source, { stringKeys: true, logLevel: "silent" });
  const root = doc.contents;
  if (
    doc.errors.length ||
    !block(root) ||
    root.has("blueprint") ||
    root.has("use_blueprint")
  )
    return;
  const fields = root.get("fields", true);
  if (!block(fields)) return;
  for (const { value: field } of fields.items) {
    if (!block(field)) continue;
    const value = field.get(key, true);
    if (
      !isScalar(value) ||
      value.range?.[0] !== start ||
      value.range[1] !== start + 1
    )
      continue;
    if (
      !field.items.some(
        ({ key: k }) => isScalar(k) && k.range?.[0] === line + indent.length,
      )
    )
      return;
    let unsafe = false;
    visit(field, {
      Node(index, node) {
        if (
          isAlias(node) ||
          node.tag ||
          node.anchor ||
          (index === "key" && isScalar(node) && node.value === "<<")
        ) {
          unsafe = true;
          return visit.BREAK;
        }
      },
    });
    if (unsafe) return;
    const selector =
      key === "required" || key === "advanced"
        ? { boolean: {} }
        : selectorConfig(field.get("selector", true), source);
    if (!selector || !("boolean" in selector || "select" in selector)) return;
    const items = selectorOptions(selector).map((option) => {
      const { label, insertText, replaceQuotes } = optionItem(option, quote);
      const wrap = replaceQuotes ? "" : quote;
      return { label, insert: wrap + insertText + wrap };
    });
    if (items.length) return { start, end, items };
  }
}
