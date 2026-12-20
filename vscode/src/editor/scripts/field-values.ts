import {
  isAlias,
  isMap,
  isScalar,
  parseDocument,
  visit,
  type YAMLMap,
} from "yaml";
import type { BlueprintInput } from "../blueprints/catalog.ts";
import { selectorProbe } from "./selector-position.ts";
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

function* scriptFields(source: string) {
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
  for (const { key, value: field } of fields.items) {
    if (block(field) && isScalar(key) && typeof key.value === "string")
      yield { id: key.value, field };
  }
}

function safeField(field: YAMLMap) {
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
  return !unsafe;
}

export function scriptFieldSelector(text: string, offset: number) {
  const probe = selectorProbe(text, offset);
  if (!probe) return;
  for (const { id, field } of scriptFields(probe.text)) {
    for (const pair of field.items) {
      if (
        !isScalar(pair.key) ||
        (pair.key.value !== "default" && pair.key.value !== "example")
      )
        continue;
      const position = probe.position(pair.key, pair.value, id);
      if (!position) continue;
      if (!safeField(field)) return;
      const selector = selectorConfig(field.get("selector", true), probe.text);
      if (!selector) return;
      const name = field.get("name");
      const input: BlueprintInput = {
        id,
        name: typeof name === "string" && name.trim() ? name.trim() : id,
        required: field.get("required") === true,
        selector,
      };
      return { position, input };
    }
  }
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
  for (const { field } of scriptFields(source)) {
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
    if (!safeField(field)) return;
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
