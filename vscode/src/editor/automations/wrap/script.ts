import { isScalar, visit, type YAMLMap } from "yaml";
import type { DocumentKind } from "../../drafts/draft.ts";
import { inputKey } from "../../configuration/blueprints/usage.ts";
import { templateNames } from "../../templates/template-names.ts";
import { variableBindings } from "../../variables/variable-references.ts";
import { variablesIn } from "../../variables/variable-scope.ts";
import type { Steps } from "./steps.ts";

// Home Assistant makes the ID from the name. Only accept names for which the
// result is certain, because the call is written before the script exists.
export function scriptId(name: string) {
  const plain = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  if (!/^[a-z\d _-]+$/.test(plain)) return;
  const id = plain.replace(/[ _-]+/g, "_").replace(/^_|_$/g, "");
  return id || undefined;
}

export type Reason = { names: string[]; why: "runtime" | "result" | "stop" };

// Steps in a script of their own no longer see what is around them. Variables
// can be passed along. A trigger or a wait cannot, and neither can a result
// that later steps need.
export function scriptInputs(
  text: string,
  kind: DocumentKind,
  { root, rows, start, end }: Steps,
): { inputs: string[] } | Reason {
  const inside = (offset: number) => offset >= start && offset < end;
  const own = rows.map(ownResult).find(Boolean);
  if (own) return { names: [own], why: "stop" };

  const inputs = new Set<string>();
  const results = new Set<string>();
  for (const { name, definition, references } of variableBindings(text, kind)) {
    const local = inside(definition.start);
    for (const reference of references) {
      if (inside(reference.start) === local) continue;
      (local ? results : inputs).add(name);
    }
  }
  if (results.size) return { names: [...results], why: "result" };

  const runtime = new Set<string>();
  visit(root, {
    Scalar(key, node) {
      if (key === "key" || !node.range || !inside(node.range[0])) return;
      if (typeof node.value !== "string" || !node.value.includes("{")) return;
      const [from, to] = node.range;
      const names = templateNames(text.slice(from, to));
      if (!names.length) return;

      // A loop or wait that moves along with the steps still works.
      const moved = new Set<string>();
      const scope = variablesIn(root, from, kind, (name, owner: YAMLMap) => {
        if (owner.range && inside(owner.range[0])) moved.add(name);
        else moved.delete(name);
      });
      const provided = new Set(
        scope.filter((item) => !item.definition).map((item) => item.name),
      );
      for (const { name } of names)
        if (provided.has(name) && !moved.has(name)) runtime.add(name);
    },
  });
  if (runtime.size) return { names: [...runtime], why: "runtime" };
  return { inputs: [...inputs].sort() };
}

// These act on the automation or script they are written in.
const personal = ["stop", "set_conversation_response"];

function ownResult(row: YAMLMap) {
  let found: string | undefined;
  visit(row, {
    Pair(_, { key }) {
      const name = isScalar(key) ? String(key.value) : "";
      // Data of an action can have any key.
      if (["data", "variables"].includes(name)) return visit.SKIP;
      if (!personal.includes(name)) return;
      found = name;
      return visit.BREAK;
    },
  });
  return found;
}

// The new script, and the step that calls it from the old place.
export function movedToScript(
  { indent, lines }: Steps,
  name: string,
  id: string,
  inputs: string[],
) {
  const fields = inputs.flatMap((input) => [
    "  " + inputKey(input) + ":",
    "    name: " + JSON.stringify(input),
  ]);
  const script = [
    "alias: " + JSON.stringify(name),
    ...(fields.length ? ["fields:", ...fields] : []),
    "sequence:",
    ...lines.map((line) => line && "  " + line.slice(indent)),
    "mode: single",
    "",
  ].join("\n");

  const lead = " ".repeat(indent);
  const call = [
    lead + "- action: script." + id,
    ...(inputs.length ? [lead + "  data:"] : []),
    ...inputs.map(
      (input) => lead + "    " + inputKey(input) + ': "{{ ' + input + ' }}"',
    ),
  ].join("\n");
  return { script, call };
}
