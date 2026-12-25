import { isMap, isScalar, parseDocument, type YAMLMap } from "yaml";
import { actionSteps, steps } from "../../completion/action-position.ts";
import { placeholders } from "../../configuration/tags.ts";
import { directScript } from "../../scripts/identities.ts";

export type ScriptCall = { id: string; start: number; end: number };

// Only steps count. The data of an event or a call can have an `action` too,
// and that is of whoever takes it.
function* allSteps(root: YAMLMap) {
  yield* actionSteps(root);

  // Which inputs of a blueprint hold steps is not known here. Each of them is
  // read as if it does.
  const inputs = root.getIn(["use_blueprint", "input"], true);
  if (isMap(inputs)) for (const { value } of inputs.items) yield* steps(value);
}

// Every step that calls a script by its own action, by the ID of the script.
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
  for (const step of allSteps(doc.contents))
    for (const name of ["action", "service"]) {
      const value = step.get(name, true);
      if (!isScalar(value) || !value.range || value.tag) continue;
      if (typeof value.value !== "string" || !directScript(value.value))
        continue;
      const [start, end] = value.range;
      calls.push({ id: value.value.slice("script.".length), start, end });
    }
  return calls.sort((a, b) => a.start - b.start);
}

// The same text, with the calls of one script changed to another ID.
export function withOtherId(text: string, from: string, to: string) {
  let changed = text;
  for (const { id, start, end } of calledScripts(text).reverse())
    if (id === from)
      changed = changed.slice(0, start) + "script." + to + changed.slice(end);
  return changed;
}
