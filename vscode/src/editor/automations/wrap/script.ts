import { isScalar, visit, type YAMLMap } from "yaml";

import { inputKey } from "../../configuration/blueprints/usage.ts";
import type { DocumentKind } from "../../drafts/draft.ts";
import { possibleNames } from "../../templates/template-names.ts";
import { returnedVariables } from "../../variables/response-variable.ts";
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
  const runtime = new Set<string>();

  // What is read on one side of the move and comes from the other.
  function read(offset: number, names: Set<string>) {
    if (!names.size) return;
    const moves = inside(offset);
    // The loop, wait or trigger that is closest comes last.
    const owners = new Map<string, YAMLMap>();
    const scope = variablesIn(root, offset, kind, (name, owner) =>
      owners.set(name, owner),
    );

    for (const { name, definition } of scope) {
      if (!names.has(name)) continue;
      const source = definition?.start ?? owners.get(name)?.range?.[0];
      const sourceMoves = source !== undefined && inside(source);
      if (sourceMoves === moves) continue;

      if (sourceMoves) results.add(name);
      else if (definition) inputs.add(name);
      else runtime.add(name);
    }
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
