import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type YAMLMap,
} from "yaml";
import { actionName, actionSteps } from "../completion/action-position.ts";
import { automationSlots } from "./automation-rows.ts";

export type TriggerId = {
  id: string;
  start: number;
  end: number;
  role: "definition" | "reference";
  implicit?: boolean;
  disabled?: boolean;
  conditionIds?: ReadonlySet<string>;
  title?: string;
};

// Home Assistant validates enabled with cv.boolean before trying a template.
function disabled(row: YAMLMap) {
  const value = row.get("enabled");
  return (
    value === false ||
    value === 0 ||
    (typeof value === "string" &&
      /^(?:0|false|no|off|disable)$/i.test(value.trim()))
  );
}

function list(value: unknown): unknown[] {
  return isSeq(value) ? value.items : [value];
}

// Home Assistant flattens one level of groups before assigning positions.
// Both explicitly named triggers and disabled ones occupy an index.
function flattened(root: YAMLMap) {
  return list(root.get("triggers", true) ?? root.get("trigger", true)).flatMap(
    (row) =>
      isMap(row) && row.items.length === 1 && row.has("triggers")
        ? list(row.get("triggers", true))
        : [row],
  );
}

function literal(value: unknown) {
  if (
    isScalar(value) &&
    !value.tag &&
    value.range &&
    (value.type === "PLAIN" ||
      value.type === "QUOTE_SINGLE" ||
      value.type === "QUOTE_DOUBLE")
  )
    return value;
}

function identifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !/\{[{%#]|\p{Cc}/u.test(value)
  );
}

function definitions(root: YAMLMap) {
  if (
    root.has("use_blueprint") ||
    root.has("sequence") ||
    root.has("trigger") === root.has("triggers")
  )
    return;
  const items: TriggerId[] = [];
  for (const row of flattened(root)) {
    if (!isMap(row) || row.has("trigger") === row.has("platform")) return;
    // Some trigger schemas promote options to the top level, replacing id.
    const options = row.get("options", true);
    if (isMap(options) && options.has("id")) return;
    const platform = literal(
      row.get("trigger", true) ?? row.get("platform", true),
    );
    if (!platform || !identifier(platform.value)) return;
    const implicit = !row.has("id");
    const node = implicit ? platform : literal(row.get("id", true));
    if (!node || !identifier(node.value)) return;
    const [start, end] = node.range!;
    const alias = row.get("alias");
    items.push({
      role: "definition",
      id: implicit ? String(items.length) : node.value,
      start,
      end,
      title:
        typeof alias === "string" && alias.trim()
          ? alias.trim()
          : platform.value,
      ...(implicit && { implicit: true }),
      ...(disabled(row) && { disabled: true }),
    });
  }
  return items;
}

export function triggerDefinitions(root: YAMLMap): TriggerId[] {
  return definitions(root) ?? [];
}

function shadowsTrigger(row: YAMLMap) {
  // A stop returns an existing variable. Only service calls assign a response.
  if (!row.has("stop") && row.get("response_variable") === "trigger")
    return true;
  return ["variables", "trigger_variables"].some((key) => {
    const variables = row.get(key, true);
    return isMap(variables) && variables.has("trigger");
  });
}

export function triggerIds(text: string): TriggerId[] | undefined {
  const doc = parseDocument(text, { stringKeys: true, prettyErrors: false });
  const root = doc.contents;
  if (doc.errors.length || doc.warnings.length || !isMap(root)) return;
  return mappedTriggerIds(root);
}

function serviceData(root: YAMLMap) {
  const payloads = new Set<unknown>();
  for (const step of actionSteps(root)) {
    if (!actionName(step)) continue;
    const data = step.get("data", true);
    if (isMap(data)) payloads.add(data);
  }
  return payloads;
}

export function mappedTriggerIds(root: YAMLMap): TriggerId[] | undefined {
  let unsafe = false;
  let payloads: Set<unknown> | undefined;
  visit(root, {
    Node(key, node, path) {
      // Secret values inside service data cannot supply a trigger ID.
      // Keep structural tags and indirect condition IDs ambiguous.
      if (
        node.tag === "!secret" &&
        isScalar(node) &&
        !node.anchor &&
        key !== "key"
      ) {
        const data = (payloads ??= serviceData(root));
        if (path.some((parent) => data.has(parent))) return;
      }
      if (
        isAlias(node) ||
        node.anchor ||
        node.tag ||
        (isMap(node) && node.has("<<"))
      ) {
        unsafe = true;
        return visit.BREAK;
      }
    },
  });
  if (unsafe) return;
  const result = definitions(root);
  if (!result) return;

  // Slots visit parents before children, including disabled branches.
  const disabledRanges: [number, number][] = [];
  for (const [section, row] of automationSlots(root, "automation")) {
    if (shadowsTrigger(row)) return;
    if (disabled(row) && row.range)
      disabledRanges.push([row.range[0], row.range[1]]);
    if (section !== "condition" || row.get("condition") !== "trigger") continue;
    const conditionIds = new Set<string>();
    for (const item of list(row.get("id", true))) {
      const node = literal(item);
      if (!node) return;
      const [start, end] = node.range!;
      // A condition coerces a numeric index to text. Only use integers with
      // an unambiguous representation across the YAML and Python readers.
      const id =
        Number.isSafeInteger(node.value) &&
        /^-?(0|[1-9]\d*)$/.test(node.source ?? "")
          ? String(node.value)
          : node.value;
      if (!identifier(id)) continue;
      conditionIds.add(id);
      result.push({
        role: "reference",
        id,
        conditionIds,
        start,
        end,
        ...(disabledRanges.some(([a, b]) => a <= start && end <= b) && {
          disabled: true,
        }),
      });
    }
  }
  return result;
}
