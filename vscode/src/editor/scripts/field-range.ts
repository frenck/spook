import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type YAMLMap,
} from "yaml";

type Span = { start: number; end: number };
type Key = Span & { name: string };

// Only plain string keys have a meaning that comes from their visible text.
// Quoted keys keep their decoded value, but only the text inside the quotes
// is selectable.
function literalKey(key: unknown): Key | undefined {
  if (
    !isScalar(key) ||
    !key.range ||
    key.tag ||
    key.anchor ||
    typeof key.value !== "string" ||
    key.value === "<<" ||
    key.type === "BLOCK_LITERAL" ||
    key.type === "BLOCK_FOLDED"
  )
    return;

  let [start, end] = key.range;
  if (key.type === "QUOTE_DOUBLE" || key.type === "QUOTE_SINGLE") {
    start += 1;
    end -= 1;
  }
  return { name: key.value, start, end };
}

function entries(
  map: YAMLMap,
): Map<string, { key: Key; value: unknown }> | undefined {
  const result = new Map<string, { key: Key; value: unknown }>();

  for (const { key, value } of map.items) {
    const parsed = literalKey(key);
    if (!parsed || result.has(parsed.name)) return;
    result.set(parsed.name, { key: parsed, value });
  }
  return result;
}

// Locate the declaration of one field in a standalone script. Anchors, tags,
// aliases and merge keys can change what a mapping says, so any of them makes
// the document too ambiguous to edit one declaration safely.
export function scriptFieldRange(text: string, name: string): Span | undefined {
  const doc = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
    prettyErrors: false,
  });
  if (doc.errors.length || doc.warnings.length) return;

  let unsupported = false;
  visit(doc, {
    Node(_, node) {
      if (isAlias(node) || node.tag || node.anchor) {
        unsupported = true;
        return visit.BREAK;
      }
    },
    Pair(_, { key }) {
      if (isScalar(key) && key.value === "<<") {
        unsupported = true;
        return visit.BREAK;
      }
    },
  });
  if (unsupported) return;

  const root = doc.contents;
  if (!isMap(root)) return;
  const rootEntries = entries(root);
  if (!rootEntries) return;

  // A single action can omit the list. A nested sequence here may instead
  // be a script dictionary containing a script named "sequence".
  const sequence = rootEntries.get("sequence")?.value;
  if (isMap(sequence)) {
    if (
      !sequence.items.length ||
      sequence.has("sequence") ||
      sequence.has("use_blueprint")
    )
      return;
  } else if (!isSeq(sequence)) return;

  const fields = rootEntries.get("fields");
  if (!fields || !isMap(fields.value)) return;
  const fieldEntries = entries(fields.value);
  if (!fieldEntries) return;

  const field = fieldEntries.get(name);
  if (!field) return;
  return { start: field.key.start, end: field.key.end };
}
