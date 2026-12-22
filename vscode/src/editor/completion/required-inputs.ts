import { isScalar, type YAMLMap } from "yaml";
import {
  actionDetails,
  type Details as ActionDetails,
} from "../actions/action-model.ts";
import { actionInputs } from "../actions/action-insertion.ts";
import {
  platformDetails,
  platformInputs,
} from "../actions/platform-insertion.ts";
import { platformRows } from "../automations/automation-rows.ts";
import { missingFields } from "../dashboards/card-requirements.ts";
import { cardSlots } from "../dashboards/card-position.ts";
import { dashboardCalls } from "../dashboards/dashboard-calls.ts";
import { requiredRowFields } from "../dashboards/entity-rows/fields.ts";
import { rowSlots } from "../dashboards/entity-rows/slots.ts";
import { referenceSource } from "../dashboards/reference-source.ts";
import type { HomeData } from "../home/home-data.ts";
import type { Scope } from "../home/platform-data.ts";
import { actionName, actionSteps } from "./action-position.ts";
import type { CompletionSource } from "./source.ts";

export type RequiredInputs = {
  start: number;
  snippet: string;
  // Whether the first input has values to choose from.
  suggest: boolean;
};

type Inputs = { lines: string[]; suggest: boolean };
type Chosen = {
  row: YAMLMap;
  value: unknown;
  read: () => Inputs | undefined | Promise<Inputs | undefined>;
};

// Any of these shows the row was filled in before, so its owner decides.
const filled = ["target", "data", "service_data", "data_template", "entity_id"];

async function action(
  data: HomeData | undefined,
  row: YAMLMap,
  name: string,
  section?: string,
) {
  if (!data || filled.some((key) => row.has(key))) return;
  const details = await actionDetails(data, name);
  if (!details) return;

  // A tap cannot store a response, and a step may name its variable already.
  const response =
    details.response && !section && !row.has("response_variable");
  const inputs: ActionDetails = { ...details, response };
  return { lines: actionInputs(inputs, section), suggest: suggested(inputs) };
}

async function platform(
  data: HomeData | undefined,
  row: YAMLMap,
  scope: Scope,
  name: string,
) {
  if (!data || row.has("target") || row.has("options")) return;
  const details = await platformDetails(data, scope, name);
  if (!details) return;

  const fields = details.fields.filter((field) => !row.has(field.id));
  const inputs = { ...details, fields };
  return { lines: platformInputs(inputs), suggest: suggested(inputs) };
}

function suggested({
  target,
  fields,
}: Pick<ActionDetails, "target" | "fields">) {
  return !!target || !!fields.find((field) => field.required)?.suggestValues;
}

// Dashboard settings differ in shape, so give each its first line.
function settings(keys: string[]): Inputs {
  const lines = keys.flatMap((key, index) => {
    const stop = "$" + (index + 1);
    if (["cards", "conditions", "elements", "entities"].includes(key))
      return [key + ":", "  - " + stop];
    if (key === "card") return [key + ":", "  type: " + stop];
    if (key === "row") return [key + ":", "  entity: " + stop];
    if (key === "target") return [key + ":", "  entity_id: " + stop];
    return [key + ": " + stop];
  });
  const plain = ["content", "heading", "label", "name", "text", "url"];
  return { lines, suggest: !!keys.length && !plain.includes(keys[0]) };
}

function* dashboardChoices(
  root: YAMLMap,
  safe: ReadonlySet<YAMLMap>,
  data?: HomeData,
): Generator<Chosen> {
  // A filter card passes the matching entities to the card it shows.
  const inherited = new Set<unknown>();
  for (const row of cardSlots(root, safe)) {
    const type = row.get("type");
    if (typeof type !== "string") continue;
    if (type === "entity-filter") inherited.add(row.get("card", true));

    yield {
      row,
      value: row.get("type", true),
      read() {
        const provided = new Set(inherited.has(row) ? ["entities"] : []);
        // With several ways to satisfy a card, the choice is not ours.
        const keys = missingFields(row, type, provided).flatMap((group) =>
          group.length === 1 || group[0] === "target" ? [group[0]] : [],
        );
        return settings(keys);
      },
    };
  }

  for (const { map, kind } of rowSlots(root, safe)) {
    const type = map.get("type");
    if (typeof type !== "string") continue;
    yield {
      row: map,
      value: map.get("type", true),
      read: () =>
        settings(requiredRowFields(kind, type).filter((key) => !map.has(key))),
    };
  }

  for (const { row, node, name, section } of dashboardCalls(root))
    yield { row, value: node, read: () => action(data, row, name, section) };
}

function* stepChoices(root: YAMLMap, data?: HomeData): Generator<Chosen> {
  if (root.has("use_blueprint")) return;
  for (const row of actionSteps(root)) {
    const name = actionName(row);
    if (name)
      yield {
        row,
        value: row.get("action", true) ?? row.get("service", true),
        read: () => action(data, row, name),
      };
  }
  for (const { scope, platform: name, row } of platformRows(root))
    yield {
      row,
      value: row.get(scope, true) ?? row.get("platform", true),
      read: () => platform(data, row, scope, name),
    };
}

// Lay out what the choice at the cursor cannot do without, below that choice.
export async function inputsAfterChoice(
  { text, kind, data }: Pick<CompletionSource, "text" | "kind" | "data">,
  offset: number,
): Promise<RequiredInputs | undefined> {
  if (kind !== "dashboard" && kind !== "automation" && kind !== "script")
    return;
  const source = referenceSource(text);
  if (!source) return;

  const { root, safe } = source;
  const choices =
    kind === "dashboard"
      ? dashboardChoices(root, safe, data)
      : stepChoices(root, data);
  for (const { row, value, read } of choices) {
    if (
      !isScalar(value) ||
      !value.range ||
      offset < value.range[0] ||
      offset > value.range[1]
    )
      continue;
    if (row.flow || row.tag || row.anchor || row.has("<<")) return;

    const rest = /^(?: *| +#.*)(?=\r?(?:\n|$))/.exec(
      text.slice(value.range[1]),
    );
    if (!rest || !row.range) return;
    const inputs = await read();
    if (!inputs?.lines.length) return;

    const column = row.range[0] - text.lastIndexOf("\n", row.range[0] - 1) - 1;
    const newline = "\n" + " ".repeat(column);
    return {
      start: value.range[1] + rest[0].length,
      snippet: inputs.lines.map((line) => newline + line).join(""),
      suggest: inputs.suggest,
    };
  }
}
