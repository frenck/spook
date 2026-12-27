import { isScalar, type YAMLMap } from "yaml";

import { actionInputs } from "../actions/action-insertion.ts";
import {
  actionDetails,
  type Details as ActionDetails,
} from "../actions/action-model.ts";
import {
  platformDetails,
  platformInputs,
} from "../actions/platform-insertion.ts";
import {
  actionName,
  actionSteps,
  platformRows,
} from "../automations/automation-rows.ts";
import { resolvedInputs } from "../blueprints/visibility.ts";
import { instance } from "../configuration/blueprints/inputs.ts";
import { inputKey } from "../configuration/blueprints/usage.ts";
import { cardSlots } from "../dashboards/card-position.ts";
import { missingFields } from "../dashboards/card-requirements.ts";
import { dashboardCalls } from "../dashboards/dashboard-calls.ts";
import { requiredRowFields } from "../dashboards/entity-rows/fields.ts";
import { rowSlots } from "../dashboards/entity-rows/slots.ts";
import { referenceSource } from "../dashboards/reference-source.ts";
import type { HomeData } from "../home/home-data.ts";
import type { Scope } from "../home/platform-data.ts";
import { lineStart } from "../yaml/lines.ts";
import { column } from "../yaml/spans.ts";
import { selectorKind } from "./action-fields.ts";
import type { CompletionSource } from "./source.ts";

type RequiredInputs = {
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

// What a blueprint asks for, below its path.
async function blueprint(
  text: string,
  kind: "automation" | "script",
  data: HomeData | undefined,
  offset: number,
): Promise<RequiredInputs | undefined> {
  const use = instance(text);
  if (!data || !use || use.inputKey !== undefined) return;
  if (offset < use.start || offset > use.end) return;

  const line = lineStart(text, use.start);
  const indent = /^( +)path: *$/.exec(text.slice(line, use.start))?.[1];
  const rest = /^(?: *| +#.*)(?=\r?(?:\n|$))/.exec(text.slice(use.end));
  if (!indent || !rest) return;

  const installed = (await data.blueprints(kind)).filter(
    (item) => item.path === use.path,
  );
  if (installed.length !== 1) return;
  const required = resolvedInputs(installed[0].inputs, new Map()).filter(
    (input) => input.required,
  );
  if (!required.length) return;

  const newline = "\n" + indent;
  const lines = required.map(
    ({ id }, index) => "  " + inputKey(id) + ": $" + (index + 1),
  );
  const { selector } = required[0];
  const type = selector && Object.keys(selector)[0];
  return {
    start: use.end + rest[0].length,
    snippet: ["input:", ...lines].map((line) => newline + line).join(""),
    suggest:
      !!selectorKind(selector) ||
      ["boolean", "select", "target"].includes(type ?? ""),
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
  if (kind !== "dashboard" && root.has("use_blueprint"))
    return blueprint(text, kind, data, offset);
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

    const indent = " ".repeat(column(text, row.range[0]));
    const newline = "\n" + indent;
    return {
      start: value.range[1] + rest[0].length,
      snippet: inputs.lines.map((line) => newline + line).join(""),
      suggest: inputs.suggest,
    };
  }
}
