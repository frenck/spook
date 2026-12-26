import { isScalar, visit, type YAMLMap } from "yaml";

import { inputKey } from "../../configuration/blueprints/usage.ts";
import type { DocumentKind } from "../../drafts/draft.ts";
import { possibleNames } from "../../templates/template-names.ts";
import { returnedVariables } from "../../variables/response-variable.ts";
import {
  type Variable,
  variableScopes,
} from "../../variables/variable-scope.ts";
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
  const runtime = new Set<string>();

  const scopes = variableScopes(root, kind);

  // What is read on one side of the move and comes from the other.
  function read(offset: number, names: Set<string>) {
    const scope = names.size ? scopes(offset) : undefined;
    if (!scope) return;
    const moves = inside(offset);

    function crossing({ definition, owner }: Variable) {
      const source = definition?.start ?? owner?.range?.[0];
      const sourceMoves = source !== undefined && inside(source);
      if (sourceMoves === moves) return;
      if (sourceMoves) return results;
      return definition ? inputs : runtime;
    }

    const found = [...names]
      .flatMap((name) => scope.get(name) ?? [])
      .filter((variable) => crossing(variable)?.has(variable.name) === false);
    // More than one is told in the order in which they are declared.
    const ordered = found.length > 1 ? scope.all() : found;
    for (const variable of ordered)
      if (names.has(variable.name)) crossing(variable)?.add(variable.name);
  }

  for (const { name, start } of returnedVariables(root))
    read(start, new Set([name]));
  visit(root, {
    Scalar(key, node) {
      if (key === "key" || !node.range) return;
      if (typeof node.value !== "string" || !node.value.includes("{")) return;
      const [from, to] = node.range;
      read(from, possibleNames(text.slice(from, to), node.value));
    },
  });
  if (results.size) return { names: [...results], why: "result" };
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
