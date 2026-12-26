import { isMap, isScalar, isSeq, visit, type YAMLMap } from "yaml";

import { actionName, automationSlots } from "../automations/automation-rows.ts";
import {
  type Named,
  targetsInMap,
  validTargetId,
} from "../targets/target-references.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import { templateEntityReferences } from "../targets/template-references.ts";
import type { Span } from "../yaml/spans.ts";
import type { Item, Version } from "./version.ts";

export type Use = {
  kind: TargetKind;
  id: string;
  // What the action, trigger or condition is that uses it, like light.turn_on.
  by?: string;
  // What a blueprint is given can be a word that only looks like an ID.
  guessed?: true;
  // The YAML makes this scene or group itself.
  created?: true;
  // What the target leaves out again.
  excluded?: Named[];
};

export type Uses = {
  targets: Use[];
  // The templates that decide what an action does, or what it does it to.
  open: string[];
  blueprints: string[];
  customCards: string[];
};

type Row = { start: number; end: number; by: string; exclude?: Span };

const isTemplate = (value: unknown): value is string =>
  typeof value === "string" && /\{[{%]/.test(value);

function rangeOf(node: YAMLMap): Span | undefined {
  return node.range ? { start: node.range[0], end: node.range[1] } : undefined;
}

function rowOf(row: YAMLMap, by: unknown): Row | undefined {
  const range = rangeOf(row);
  if (!range || typeof by !== "string") return;
  const target = row.get("target", true);
  const exclude = isMap(target) && target.get("exclude", true);
  return {
    ...range,
    by,
    exclude: isMap(exclude) ? rangeOf(exclude) : undefined,
  };
}

// The rows that use something, with what each of them is.
function rowsOf({ kind, root }: Item): Row[] {
  const rows: (Row | undefined)[] = [];
  if (kind === "dashboard")
    visit(root, {
      Map(_, map) {
        const action = map.get("action");
        if (action === "perform-action" || action === "call-service")
          rows.push(
            rowOf(map, map.get("perform_action") ?? map.get("service")),
          );
      },
    });
  else
    for (const [section, row] of automationSlots(root, kind)) {
      if (section === "step") rows.push(rowOf(row, actionName(row)));
      if (section === "trigger")
        rows.push(rowOf(row, row.get("trigger") ?? row.get("platform")));
      if (section === "condition") rows.push(rowOf(row, row.get("condition")));
    }
  return rows.filter((row) => row !== undefined);
}

const inside = (offset: number, range: Span | undefined) =>
  !!range && range.start <= offset && offset < range.end;

function written(item: Item): Use[] {
  const rows = rowsOf(item);
  const refs = targetsInMap(item.document, item.kind, item.root);
  return refs.flatMap((ref) => {
    const around = rows.filter((row) => inside(ref.start, row));
    // The innermost one is the one that uses it.
    const row = around.sort((a, b) => a.end - a.start - (b.end - b.start))[0];
    if (inside(ref.start, row?.exclude)) return [];
    return [
      {
        kind: ref.kind,
        id: ref.id,
        by: row?.by,
        ...(ref.created && { created: true as const }),
        ...(ref.step?.excluded?.length && { excluded: ref.step.excluded }),
      },
    ];
  });
}

const targetKeys = [
  "entity_id",
  "device_id",
  "area_id",
  "floor_id",
  "label_id",
];

const scriptActions = ["turn_on", "turn_off", "toggle", "reload"];

function* scalars(value: unknown): Generator<unknown> {
  if (isScalar(value)) yield value.value;
  if (isSeq(value)) for (const item of value.items) yield* scalars(item);
}

// What a step uses without naming it as a target, and the templates that keep
// Spook from knowing.
function lookAtSteps({ kind, root }: Item, uses: Uses) {
  for (const [section, step] of automationSlots(root, kind)) {
    if (section !== "step") continue;

    const scene = step.get("scene");
    if (typeof scene === "string" && validTargetId("entity", scene))
      uses.targets.push({ kind: "entity", id: scene, by: "scene.turn_on" });

    const action = actionName(step);
    const [domain, script] = action?.split(".") ?? [];
    if (action && domain === "script" && !scriptActions.includes(script))
      uses.targets.push({ kind: "entity", id: action, by: "script.turn_on" });

    const names = ["action", "service", "service_template", "scene"];
    const aims = [
      ...names.map((key) => step.get(key, true)),
      step.get("target", true),
      step.get("entity_id", true),
    ];
    for (const key of ["target", "data", "service_data", "data_template"]) {
      const block = step.get(key, true);
      if (isMap(block))
        for (const target of targetKeys) aims.push(block.get(target, true));
    }
    const called = action ?? "";
    for (const aim of aims)
      for (const value of scalars(aim))
        if (isTemplate(value)) uses.open.push(`${called} ${value}`);
  }
}

// Spook does not know what a blueprint does with what it is given, so it can be
// what any action does.
export const anything = "homeassistant.turn_on";

function lookAtBlueprint({ root }: Item, uses: Uses) {
  const instance = root.get("use_blueprint", true);
  if (!isMap(instance)) return;
  const path = instance.get("path");
  uses.blueprints.push(typeof path === "string" ? path : "");

  const input = instance.get("input", true);
  if (!isMap(input)) return;
  visit(input, {
    Scalar(key, { value }, path) {
      if (key === "key" || typeof value !== "string") return;
      const names = path.flatMap((node) =>
        "key" in node && isScalar(node.key) ? String(node.key.value) : [],
      );
      const named = targetKeys.find((target) => target === names.at(-1));
      const kinds = named
        ? [named.slice(0, -3) as TargetKind]
        : (["entity", "device", "area", "floor", "label"] as const);
      for (const kind of kinds)
        if (validTargetId(kind, value))
          uses.targets.push({ kind, id: value, by: anything, guessed: true });
    },
  });
}

function lookAtScene({ root }: Item, uses: Uses) {
  const entities = root.get("entities", true);
  if (!isMap(entities)) return;
  for (const { key } of entities.items) {
    const id = isScalar(key) ? key.value : undefined;
    if (typeof id === "string" && validTargetId("entity", id))
      uses.targets.push({ kind: "entity", id, by: "scene.apply" });
  }
}

// A custom card owns its configuration, so only that card knows what is in it.
function lookAtCards({ root }: Item, uses: Uses) {
  visit(root, {
    Map(_, map) {
      const type = map.get("type");
      if (typeof type === "string" && type.startsWith("custom:"))
        uses.customCards.push(JSON.stringify(map.toJSON()));
    },
  });
}

const known = new WeakMap<Version, Uses>();

// More than one part of a summary asks for these, and a version never changes.
export function usesOf(version: Version): Uses {
  let uses = known.get(version);
  if (!uses) known.set(version, (uses = readUses(version)));
  return uses;
}

function readUses({ items }: Version): Uses {
  const uses: Uses = {
    targets: [],
    open: [],
    blueprints: [],
    customCards: [],
  };
  for (const item of items) {
    uses.targets.push(...written(item));
    const { kind, text } = item;
    if (kind === "dashboard") lookAtCards(item, uses);
    else if (kind === "scene") lookAtScene(item, uses);
    else {
      lookAtSteps(item, uses);
      lookAtBlueprint(item, uses);
    }
    const domain =
      kind === "automation" || kind === "script" ? kind : undefined;
    for (const { id } of templateEntityReferences(text, domain))
      uses.targets.push({ kind: "entity", id });
  }
  return uses;
}
