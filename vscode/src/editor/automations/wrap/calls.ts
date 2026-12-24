import { isMap, isScalar, parseDocument, visit } from "yaml";
import { placeholders } from "../../configuration/tags.ts";
import { directScript } from "../../scripts/identities.ts";

export type ScriptCall = { id: string; start: number; end: number };

// What goes with a call is of whoever takes it. It can have an `action` too.
const given = ["data", "variables", "metadata"];

// Every step that calls a script by its own action, by the ID of the script.
// A blueprint can get such steps as an input, so this looks at all of it.
export function calledScripts(text: string): ScriptCall[] {
  if (!text.includes("script.")) return [];
  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
    customTags: placeholders,
  });
  if (doc.errors.length || !isMap(doc.contents)) return [];

  const calls: ScriptCall[] = [];
  visit(doc, {
    Pair(_, { key, value }) {
      const name = isScalar(key) ? key.value : undefined;
      if (given.includes(String(name))) return visit.SKIP;
      if (name !== "action" && name !== "service") return;
      if (!isScalar(value) || !value.range || value.tag) return;
      if (typeof value.value !== "string" || !directScript(value.value)) return;
      const [start, end] = value.range;
      calls.push({ id: value.value.slice("script.".length), start, end });
    },
  });
  return calls;
}
