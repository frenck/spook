import { isMap, isScalar, isSeq, type Pair } from "yaml";

import { mapping } from "../../protocol/values.ts";
import {
  type ConfigurationDocument,
  configurationYaml,
} from "../configuration/sections.ts";
import { parseDraft, render } from "../drafts/draft.ts";
import { sameContent } from "../drafts/merge-plan.ts";
import { mergeScene } from "../drafts/scene-capture.ts";
import { lineStart } from "../yaml/lines.ts";
import { parseYaml } from "../yaml/parse.ts";

function entries(doc: ConfigurationDocument) {
  const { contents, errors } = configurationYaml(doc);
  const entities =
    !errors.length && isMap(contents) && contents.get("entities", true);
  return isMap(entities)
    ? { items: entities.items, flow: entities.flow }
    : undefined;
}

function idOf({ key }: Pair) {
  return isScalar(key) && typeof key.value === "string" && key.range
    ? { id: key.value, start: key.range[0], end: key.range[1] }
    : undefined;
}

function endOf(pair: Pair) {
  const { value } = pair;
  const range =
    value && typeof value === "object" && "range" in value
      ? (value.range as [number, number, number] | null | undefined)
      : undefined;
  return Math.max(idOf(pair)?.end ?? 0, range?.[1] ?? 0);
}

// The entity of a scene that a place in its text is about.
export function entityAt(doc: ConfigurationDocument, offset: number) {
  for (const pair of entries(doc)?.items ?? []) {
    const key = idOf(pair);
    if (key && offset >= key.start && offset <= endOf(pair)) return key.id;
  }
}

// The lines of one entity with other values in them. A comment beside a value
// that is still there stays.
function rewritten(lines: string, id: string, value: Record<string, unknown>) {
  const doc = parseYaml(lines);
  const entry = doc.getIn([id], true);
  if (doc.errors.length || !isMap(entry) || entry.flow)
    return render({ [id]: value });

  for (const { key } of [...entry.items])
    if (isScalar(key) && !Object.hasOwn(value, String(key.value)))
      entry.delete(key);
  for (const [key, next] of Object.entries(value)) {
    const node = entry.get(key, true);
    if (isScalar(node) && !(next && typeof next === "object")) {
      if (node.value !== next) node.value = next;
      continue;
    }
    const created = doc.createNode(next);
    if (isSeq(node) && isSeq(created)) created.flow = node.flow;
    entry.set(key, created);
  }
  return doc.toString({ lineWidth: 0 });
}

// Changes only the lines of this entity. Everything else keeps the way it was
// written.
export function entryEdit(
  doc: ConfigurationDocument,
  id: string,
  value: Record<string, unknown>,
) {
  const text = doc.getText();
  const config = parseDraft(text, "scene");
  if (!mapping(config.entities)) return;
  const wanted = { ...config, entities: { ...config.entities, [id]: value } };

  const found = entries(doc);
  const pair = found?.items.find((item) => idOf(item)?.id === id);
  const key = pair && idOf(pair);
  if (!found || !key) return;
  const { start } = key;
  // An empty line below it is not a part of it.
  const end = text.slice(0, endOf(pair)).trimEnd().length;
  const indent = text.slice(lineStart(text, start), start);
  if (!found.flow && /^ *$/.test(indent)) {
    const line = text.includes("\r\n") ? "\r\n" : "\n";
    const part = rewritten(indent + text.slice(start, end), id, value)
      .trimEnd()
      .split("\n")
      .join(line + indent);
    try {
      const next = text.slice(0, start) + part + text.slice(end);
      if (sameContent(parseDraft(next, "scene"), wanted))
        return { start, end, text: part };
    } catch {
      // Then the whole scene is written again.
    }
  }
  return {
    start: 0,
    end: text.length,
    text: mergeScene(text, new Map([[id, value]])),
  };
}
