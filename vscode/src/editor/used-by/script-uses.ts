import { isMap, isScalar, isSeq, visit, type YAMLMap } from "yaml";

import { actionSteps } from "../automations/automation-rows.ts";
import { dashboardCalls } from "../dashboards/dashboard-calls.ts";
import { directScript } from "../scripts/identities.ts";
import type { Call } from "./fit.ts";

// The action keeps the key of the script, also when somebody renames its
// entity. Both can start it.
export type ScriptName = { action: string; entity: string };

// One place in a text that starts a script, or has it on a dashboard.
export type ScriptUse = {
  id: string;
  // Whether the id is that of the action. Otherwise it is the entity.
  direct: boolean;
  start: number;
  call?: Call;
};

export function isUseOf(use: ScriptUse, { action, entity }: ScriptName) {
  return use.id === (use.direct ? action : entity);
}

const starts = new Set([
  "script.turn_on",
  "script.toggle",
  "homeassistant.turn_on",
  "homeassistant.toggle",
]);

function text(node: unknown) {
  if (isScalar(node) && !node.tag && typeof node.value === "string")
    return node.value;
}

function given(...nodes: unknown[]): Call {
  const call: Call = { names: [], positions: 0 };
  for (const node of nodes) {
    if (node === undefined || (isScalar(node) && !node.tag && !node.source))
      continue;
    if (!isMap(node) || node.tag) {
      call.open = true;
      continue;
    }
    for (const { key } of node.items) {
      const name = text(key);
      // A merge key brings names that are written somewhere else.
      if (name === undefined || name === "<<") call.open = true;
      else call.names.push(name);
    }
  }
  return call;
}

function scriptsIn(node: unknown) {
  const ids = isSeq(node) ? node.items : [node];
  return ids
    .flatMap((id) => text(id)?.split(",") ?? [])
    .map((id) => id.trim())
    .filter((id) => id.startsWith("script."));
}

function* started(
  action: string,
  step: YAMLMap,
  data: unknown,
): Generator<{ id: string; direct: boolean; call: Call }> {
  const target = step.get("target", true);
  if (directScript(action)) {
    yield { id: action, direct: true, call: given(data, target) };
    return;
  }
  if (!starts.has(action)) return;

  const ids = new Set(
    [step, target, data].flatMap((owner) =>
      isMap(owner) ? scriptsIn(owner.get("entity_id", true)) : [],
    ),
  );
  if (!ids.size) return;
  // Only this one hands something to the script. The others just start it.
  const call =
    action !== "script.turn_on"
      ? given()
      : given(isMap(data) ? data.get("variables", true) : data);
  for (const id of ids) yield { id, direct: false, call };
}

// What somebody fills in for a blueprint can be whole steps.
function* blueprintSteps(inputs: unknown) {
  const maps: YAMLMap[] = [];
  if (isMap(inputs) || isSeq(inputs))
    visit(inputs, {
      Map(_, node) {
        maps.push(node);
      },
    });
  yield* maps;
}

function* flowSteps(root: YAMLMap) {
  const blueprint = root.get("use_blueprint", true);
  if (isMap(blueprint)) yield* blueprintSteps(blueprint.get("input", true));
  else yield* actionSteps(root);
}

// Every script that is started from here. A home can have thousands of texts
// and a file a hundred scripts, so a text is only read once for all of them.
export function scriptUses(root: YAMLMap, dashboard: boolean): ScriptUse[] {
  const uses: ScriptUse[] = [];
  function add(node: unknown, step: YAMLMap, data: unknown) {
    const action = text(node);
    if (!action || !isScalar(node) || !node.range) return;
    for (const use of started(action, step, data))
      uses.push({ ...use, start: node.range[0] });
  }

  if (!dashboard) {
    for (const step of flowSteps(root)) {
      const node = step.get(step.has("action") ? "action" : "service", true);
      const data = ["data", "service_data", "data_template"].find((key) =>
        step.has(key),
      );
      add(node, step, data && step.get(data, true));
    }
    return uses;
  }

  const actions = new Set<unknown>();
  for (const { node, row, data } of dashboardCalls(root)) {
    add(node, row, data);
    actions.add(node);
  }

  // A script that is on a dashboard is there to be started. An action has the
  // key of a script, which another one can have as its entity.
  visit(root, {
    Scalar(key, node) {
      const id = key !== "key" && !actions.has(node) && text(node);
      if (id && node.range && directScript(id))
        uses.push({ id, direct: false, start: node.range[0] });
    },
  });
  return uses;
}
