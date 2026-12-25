import { isMap, LineCounter, parseDocument, visit } from "yaml";

import type { CompletionSource } from "../completion/source.ts";
import { placeholders } from "../configuration/tags.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { collectScriptLinks } from "../navigation/script-links.ts";
import { targetsInMap } from "../targets/target-references.ts";
import { scanTemplateNames } from "../templates/template-names.ts";

const helpers = new Set([
  "states",
  "state_attr",
  "is_state",
  "is_state_attr",
  "has_value",
  "is_hidden_entity",
]);

// A call names a script by its key, which is not always its entity ID.
type Use = { id: string; start: number; call?: true };

// Scan the original YAML so block indentation, doubled single quotes and
// escaped double quotes don't shift the entity relative to the cursor.
function* templateUses(source: string, start: number): Generator<Use> {
  if (!source.includes("{{") && !source.includes("{%")) return;
  for (const { name, end } of scanTemplateNames(source, true) ?? []) {
    if (!helpers.has(name)) continue;
    const tail = source.slice(end);
    if (name === "states") {
      const property = /^\.([a-z_][a-z0-9_]*\.[a-z0-9_]+)\b/.exec(tail);
      if (property) yield { id: property[1], start: start + end + 1 };
    }
    const arg =
      /^\s*\(\s*(?:entity_id\s*=\s*)?(''|\\"|'|")([a-z_][a-z0-9_]*\.[a-z0-9_]+)\1\s*[,)]/.exec(
        tail,
      );
    if (arg)
      yield { id: arg[2], start: start + end + arg[0].lastIndexOf(arg[2]) };
  }
}

export function parseEntitySource(text: string) {
  const lines = new LineCounter();
  const doc = parseDocument(text, {
    prettyErrors: false,
    stringKeys: true,
    customTags: placeholders,
    lineCounter: lines,
    logLevel: "error",
  });
  return { doc, lines };
}

// Only count actual targets, direct script invocations and literal Jinja reads.
// Data and service names can look like entity IDs even in valid YAML.
export function entityUses(
  text: string,
  kind?: DocumentKind,
  { doc, lines } = parseEntitySource(text),
): Use[] | undefined {
  if (doc.errors.length || doc.warnings.length) return;
  const uses = new Map<number, Use>();
  if (kind) {
    if (!isMap(doc.contents)) return;
    for (const target of targetsInMap(text, kind, doc.contents))
      if (target.kind === "entity")
        uses.set(target.start, { id: target.id, start: target.start });
  }
  if (kind && kind !== "dashboard" && isMap(doc.contents)) {
    const scripts = collectScriptLinks(text, lines);
    scripts.calls(doc.contents);
    for (const { id, start, entity } of scripts.links)
      uses.set(start, { id, start, ...(!entity && { call: true }) });
  }
  visit(doc, {
    Scalar(key, node) {
      if (
        key === "key" ||
        node.tag ||
        !node.range ||
        typeof node.value !== "string"
      )
        return;
      const [start, end] = node.range;
      for (const ref of templateUses(text.slice(start, end), start))
        uses.set(ref.start, ref);
    },
  });
  return [...uses.values()];
}

export function sourceEntity(source: CompletionSource, offset: number) {
  if (!source.documentEntities)
    return entityUnderCursor(source.text, offset, source.kind);
  const position = source.start + offset;
  return source
    .documentEntities()
    .find(({ start, id }) => start <= position && position <= start + id.length)
    ?.id;
}

export function entityUnderCursor(
  text: string,
  offset: number,
  kind?: DocumentKind,
) {
  return entityUses(text, kind)?.find(
    ({ start, id }) => start <= offset && offset <= start + id.length,
  )?.id;
}
