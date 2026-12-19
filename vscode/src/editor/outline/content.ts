import { isMap, isScalar, parseDocument } from "yaml";
import type { CompletionSource } from "../completion/source.ts";
import { placeholders } from "../configuration/tags.ts";
import { entityUses } from "../explore/entity-at.ts";
import { configurationOutline } from "../navigation/configuration-outline.ts";
import { outline } from "../navigation/outline.ts";
import type { OutlineItem } from "../navigation/outline-item.ts";

export type Place = { start: number; end: number };
export type Use = { id: string; start: number };

// Everything the outline knows about one document, in document offsets.
export type Content = {
  // Triggers, conditions and actions, or dashboard views and cards.
  structure: OutlineItem[];
  // Name of the automation or script, when the YAML gives one.
  title?: string;
  // Undefined when the YAML could not be read reliably.
  uses?: Use[];
  blueprint?: Place & { path: string };
};

function shiftItems(items: OutlineItem[], by: number): OutlineItem[] {
  if (!by) return items;
  return items.map((item) => ({
    ...item,
    start: item.start + by,
    end: item.end + by,
    selectionStart: item.selectionStart + by,
    selectionEnd: item.selectionEnd + by,
    children: shiftItems(item.children, by),
  }));
}

function blueprintOf(text: string, start: number) {
  const { contents } = parseDocument(text, {
    stringKeys: true,
    customTags: placeholders,
    prettyErrors: false,
    logLevel: "error",
  });
  const instance = isMap(contents)
    ? contents.get("use_blueprint", true)
    : undefined;
  const path = isMap(instance) ? instance.get("path", true) : undefined;
  if (!isScalar(path) || typeof path.value !== "string" || !path.range) return;
  return {
    path: path.value,
    start: start + path.range[0],
    end: start + path.range[1],
  };
}

// A linked file offers one automation or script at the cursor, with its
// offsets inside the file. Outside of those, only the file-wide entity index
// is available.
function linked(source: CompletionSource): Content {
  const { text, start, kind } = source;
  if (!kind) return { structure: [], uses: source.documentEntities?.() };
  const [flow] = configurationOutline(text, kind);
  return {
    structure: shiftItems(flow?.children ?? [], start),
    title: flow?.name,
    uses: entityUses(text, kind)?.map((use) => ({
      id: use.id,
      start: use.start + start,
    })),
    blueprint: blueprintOf(text, start),
  };
}

function managed({ text, kind }: CompletionSource): Content {
  if (!kind) return { structure: [] };
  return {
    structure: outline(text, kind),
    uses: entityUses(text, kind),
    blueprint: kind === "dashboard" ? undefined : blueprintOf(text, 0),
  };
}

export function readContent(source: CompletionSource): Content {
  // Only linked files carry a file-wide index. A managed draft is one document.
  return source.documentEntities ? linked(source) : managed(source);
}

// The part of the file this content describes. A cursor inside it needs no
// new reading, while a file-wide fallback always has to look again.
export function covers(source: CompletionSource, offset: number) {
  return (
    !!source.kind &&
    offset >= source.start &&
    offset <= source.start + source.text.length
  );
}
