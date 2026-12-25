import { isMap, isScalar, isSeq, parseDocument } from "yaml";

import { countText } from "../../i18n.ts";
import type { CompletionSource } from "../completion/source.ts";
import { blueprint, instance } from "../configuration/blueprints/inputs.ts";
import { placeholders } from "../configuration/tags.ts";
import { entityUses, parseEntitySource } from "../explore/entity-at.ts";
import { configurationOutline } from "../navigation/configuration-outline.ts";
import { outline } from "../navigation/outline.ts";
import type { OutlineItem } from "../navigation/outline-item.ts";
import { dashboardContent } from "./dashboard.ts";

export type Place = { start: number; end: number };
export type Use = { id: string; start: number };
export type Input = Place & { name: string; value?: string; refs?: Place[] };

// Everything the outline knows about one document, in document offsets.
export type Content = {
  // Triggers, conditions and actions, or dashboard views and cards.
  structure: OutlineItem[];
  // Name of the automation or script, when the YAML gives one.
  title?: string;
  // Undefined when the YAML could not be read reliably.
  uses?: Use[];
  // Selects the path; the inputs select their keys.
  blueprint?: Place & { path: string; inputs: Input[] };
  declarations?: Input[];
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

// A quoted path or key selects what is inside its quotes.
function unquoted(text: string, { start, end }: Place): Place {
  const quote = text[start];
  if (
    (quote === '"' || quote === "'") &&
    end - start > 1 &&
    text[end - 1] === quote
  )
    return { start: start + 1, end: end - 1 };
  return { start, end };
}

function shift({ start, end }: Place, by: number): Place {
  return { start: start + by, end: end + by };
}

function summary(value: unknown) {
  if (isSeq(value))
    return countText(value.items.length, "{0} item", "{0} items");
  if (isMap(value)) return countText(value.items.length, "{0} key", "{0} keys");
  if (!isScalar(value) || value.value === null || value.value === "") return;
  return String(value.value);
}

// The values an instance gives its inputs, keyed by where their key starts.
function inputValues(text: string) {
  const { contents } = parseDocument(text, {
    stringKeys: true,
    customTags: placeholders,
    prettyErrors: false,
    logLevel: "error",
  });
  const use = isMap(contents) ? contents.get("use_blueprint", true) : undefined;
  const input = isMap(use) ? use.get("input", true) : undefined;
  const values = new Map<number, string | undefined>();
  if (isMap(input))
    for (const { key, value } of input.items)
      if (isScalar(key) && key.range) values.set(key.range[0], summary(value));
  return values;
}

// The same reading of use_blueprint that checks and references rely on.
function blueprintOf(text: string, start: number): Content["blueprint"] {
  const item = instance(text);
  if (!item) return;

  const values = inputValues(text);
  return {
    path: item.path,
    ...shift(unquoted(text, item), start),
    inputs: Array.from(item.inputs, ([name, span]) => ({
      name,
      value: values.get(span.start),
      ...shift(unquoted(text, span), start),
    })),
  };
}

function declarations({ text, start, kind }: CompletionSource) {
  if (!text.includes("blueprint")) return;
  const definition = blueprint(text);
  if (
    !definition ||
    definition.domain !== kind ||
    definition.problems.some((problem) => problem.kind === "duplicate")
  )
    return;
  const inputs = new Map<string, Input>();
  for (const [name, field] of definition.inputs) {
    inputs.set(name, {
      name,
      ...shift(unquoted(text, field), start),
      value: field.required ? "Required" : undefined,
      refs: [],
    });
  }
  for (const ref of definition.refs)
    inputs.get(ref.name)?.refs?.push(shift(unquoted(text, ref), start));
  return [...inputs.values()];
}

// A linked file offers one automation or script at the cursor, with its
// offsets inside the file. Outside of those, only the file-wide entity index
// is available.
function linked(source: CompletionSource): Content {
  const { text, start, kind } = source;
  if (!kind) return { structure: [], uses: source.documentEntities?.() };
  const [flow] = configurationOutline(text, kind);
  const linkedInstance = blueprintOf(text, start);
  const uses = entityUses(text, kind)?.map((use) => ({
    id: use.id,
    start: use.start + start,
  }));
  if (uses && linkedInstance && source.blueprintEntities) {
    // Selector-confirmed input spans are already in whole-file coordinates.
    // The ordinary index can also contain entity-like text in other fields.
    for (const ref of source.blueprintEntities()) {
      const offset = ref.start - start;
      if (offset >= 0 && text.startsWith(ref.id, offset)) uses.push(ref);
    }
    uses.sort((a, b) => a.start - b.start);
  }
  return {
    structure: shiftItems(flow?.children ?? [], start),
    title: flow?.name,
    uses,
    blueprint: linkedInstance,
    declarations: linkedInstance ? undefined : declarations(source),
  };
}

// Managed flows share one syntax tree for structure, references and targets.
// Tagged YAML needs different tag handling in the individual readers.
export function outlineDocument(source: CompletionSource) {
  if (
    source.documentEntities ||
    !source.kind ||
    source.kind === "dashboard" ||
    source.text.includes("!")
  )
    return;
  return parseEntitySource(source.text);
}

export function readContent(
  source: CompletionSource,
  parsed = outlineDocument(source),
): Content {
  const { text, kind, start } = source;
  if (kind === "dashboard") {
    const content = dashboardContent(text);
    if (!start) return content;
    return {
      structure: shiftItems(content.structure, start),
      uses: content.uses?.map((use) => ({
        id: use.id,
        start: use.start + start,
      })),
    };
  }
  // Only linked files carry a file-wide index. A managed draft is one document.
  if (source.documentEntities) return linked(source);
  if (!kind) return { structure: [] };
  return {
    structure: outline(text, kind, parsed?.doc),
    uses: entityUses(text, kind, parsed),
    blueprint:
      parsed &&
      isMap(parsed.doc.contents) &&
      !parsed.doc.contents.has("use_blueprint")
        ? undefined
        : blueprintOf(text, 0),
  };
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
