import { isMap, isScalar, isSeq, type YAMLMap } from "yaml";
import { automationSlots, rows } from "../../automations/automation-rows.ts";
import { possibleCredential } from "../../configuration/credentials.ts";
import {
  targetsInMap,
  validTargetId,
} from "../../targets/target-references.ts";
import type { TargetKind } from "../../targets/target-registry.ts";
import { dottedOf, isTemplate, literalsOf, wordsOf } from "./jinja.ts";
import type { Span } from "../../yaml/spans.ts";
import { mentionsOf, type Mention } from "./mentions.ts";
import { isOnlyText, spotsIn, type Spot } from "./scope.ts";
import { isSecret, type Source } from "./source.ts";

export type ValueKind =
  "time" | "duration" | "brightness" | "temperature" | "threshold" | "secret";

// Something that can become an input, and everywhere it is.
export type Candidate = {
  kind: TargetKind | ValueKind;
  // An ID, or a value as Home Assistant reads it.
  value: unknown;
  // The setting it was found in first.
  field: string;
  // The entities a threshold is about.
  about: string[];
  mentions: Mention[];
};

// Whether the home has something. Nobody knows without a connection.
export type Home = {
  has(kind: TargetKind, id: string): boolean | undefined;
};

const things = ["entity", "device", "area", "floor", "label"] as const;

export function isThing(kind: Candidate["kind"]): kind is TargetKind {
  return things.some((thing) => thing === kind);
}

// The functions that take one of these as what they are about.
const functions: Record<TargetKind, ReadonlySet<string>> = {
  entity: new Set([
    ...["states", "state_attr", "is_state", "is_state_attr", "has_value"],
    ...["is_hidden_entity", "entity_name", "config_entry_id", "expand"],
    ...["device_id", "state_translated", "closest", "distance"],
  ]),
  device: new Set([
    ...["device_attr", "is_device_attr", "device_entities", "device_name"],
  ]),
  area: new Set(["area_name", "area_entities", "area_devices"]),
  floor: new Set(["floor_name", "floor_areas", "floor_entities"]),
  label: new Set([
    ...["label_name", "label_description", "label_areas", "label_devices"],
    ...["label_entities"],
  ]),
};

// Settings that hold the name of an action, a trigger or a condition. Such a
// name looks like an entity, and is none.
const names = new Set([
  ...["action", "service", "trigger", "platform", "condition", "event"],
  ...["event_type", "id", "unique_id"],
]);

const entityId = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const registryId = /^[0-9a-f]{32}$/;
const clock = /^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
const length = /^\d+:[0-5]?\d(?::[0-5]?\d(?:\.\d+)?)?$/;
const password =
  /(?:^|[_-])(?:password|passwd|passphrase|api[_-]?key|secret|token|authorization)$|^(?:code|pin)$/i;

export function looksSecret(field: string, value: unknown) {
  if (isTemplate(value) || value === "") return false;
  if (typeof value !== "string" && typeof value !== "number") return false;
  if (password.test(field)) return true;
  // A sentence that mentions one is more than the password.
  return possibleCredential(String(value)) && !/\s/.test(String(value));
}

type Found = Omit<Candidate, "mentions"> & { places: Span[] };
type Add = (
  kind: Candidate["kind"],
  value: unknown,
  field: string,
  place?: Span,
  about?: string[],
) => void;

// Everything that somebody else may want another value for, in the order of the
// text. One thing is in here once, however many places have it.
export function candidatesIn(source: Source, home?: Home): Candidate[] {
  const { root, kind, text } = source;
  const spots = spotsIn(root);
  const found = new Map<string, Found>();

  const add: Add = (kind, value, field, place, about = []) => {
    const id = JSON.stringify(
      isThing(kind) || kind === "secret" || kind === "time"
        ? [kind, value]
        : [kind, field, value, about],
    );
    const known = found.get(id) ?? { kind, value, field, about, places: [] };
    if (place) known.places.push(place);
    found.set(id, known);
  };

  // The automation can make a scene or a group itself, under a fixed name.
  for (const { kind: thing, id, created } of targetsInMap(text, kind, root))
    if (!created) add(thing, id, thing + "_id");
  addSpots(spots, add, home);
  addValues(source, add);

  const all = [...found.values()];
  const twice = (value: unknown) =>
    all.filter((other) => other.value === value).length > 1;
  return all
    .map(({ places, ...candidate }) => ({
      ...candidate,
      mentions: mentionsOf(source, spots, {
        ...candidate,
        places,
        ambiguous: twice(candidate.value),
        functions: isThing(candidate.kind)
          ? functions[candidate.kind]
          : undefined,
      }),
    }))
    .filter(({ mentions }) => mentions.length)
    .sort((a, b) => a.mentions[0].start - b.mentions[0].start);
}

// Whether an input can take over at least one of its places.
export function canBeInput({ mentions }: Candidate) {
  return mentions.some(({ how }) => how !== "left");
}

// IDs and secrets outside the places that Home Assistant has for a target.
function addSpots(spots: Spot[], add: Add, home?: Home) {
  for (const { node, keys, isKey } of spots) {
    const { value } = node;
    const field = keys.at(-1) ?? "";
    if (isKey || isOnlyText(keys)) continue;

    if (isSecret(node)) add("secret", value, field);
    else if (isTemplate(value))
      addFromTemplate(value, names.has(field), add, home);
    else if (names.has(field)) continue;
    else if (looksSecret(field, value)) add("secret", value, field);
    else if (typeof value !== "string") continue;
    else if (entityId.test(value)) {
      if (/(?:^|_)entity(?:_id)?$/.test(field) || home?.has("entity", value))
        add("entity", value, field);
    } else if (registryId.test(value)) {
      // A step of a device can name its entity by an ID without a dot.
      if (field === "entity_id") add("entity", value, field);
      if (field === "device_id") add("device", value, field);
    }
  }
}

function addFromTemplate(
  template: string,
  isName: boolean,
  add: Add,
  home?: Home,
) {
  const words = wordsOf(template) ?? [];
  for (const { value, given = "" } of literalsOf(words)) {
    const kind = things.find(
      (kind) => functions[kind].has(given) && validTargetId(kind, value),
    );
    if (kind) add(kind, value, "");
    else if (!isName && entityId.test(value) && home?.has("entity", value))
      add("entity", value, "");
  }
  for (const { id } of dottedOf(words)) add("entity", id, "");
}

const valueFields: Record<string, ValueKind> = {
  transition: "duration",
  duration: "duration",
  brightness: "brightness",
  brightness_pct: "brightness",
  temperature: "temperature",
  target_temp_high: "temperature",
  target_temp_low: "temperature",
};

function addValues({ root, kind, text }: Source, add: Add) {
  function addOne(
    row: YAMLMap,
    field: string,
    kind: ValueKind,
    about?: string[],
  ) {
    const pair = row.items.find(
      ({ key }) => isScalar(key) && key.value === field,
    );
    const { value: node } = pair ?? {};
    for (const one of isSeq(node) ? node.items : [node]) {
      const place = valuePlace(text, one, pair?.key);
      const value = isMap(one) || isScalar(one) ? one.toJSON() : undefined;
      if (place && fits(kind, value)) add(kind, value, field, place, about);
    }
  }

  for (const [section, row] of automationSlots(root, kind)) {
    if (section === "trigger" || section === "condition") {
      const about = aboutOf(row);
      const options = row.get("options", true);
      addOne(row, "for", "duration");
      for (const field of ["at", "after", "before"]) addOne(row, field, "time");
      for (const field of ["above", "below"])
        addOne(row, field, "threshold", about);
      if (isMap(options)) {
        addOne(options, "for", "duration");
        for (const limits of rows(options.get("threshold", true)))
          for (const field of ["value", "value_min", "value_max"])
            for (const limit of rows(limits.get(field, true)))
              addOne(limit, "number", "threshold", about);
      }
    }
    if (section !== "step") continue;
    addOne(row, "delay", "duration");
    addOne(row, "timeout", "duration");
    const data = row.get("data", true) ?? row.get("service_data", true);
    if (!isMap(data)) continue;
    for (const [field, kind] of Object.entries(valueFields))
      addOne(data, field, kind);
  }
}

function aboutOf(row: YAMLMap) {
  const target = row.get("target", true);
  const about =
    row.get("entity_id", true) ??
    (isMap(target) ? target.get("entity_id", true) : undefined);
  return (isSeq(about) ? about.items : [about]).flatMap((one) =>
    isScalar(one) && typeof one.value === "string" ? [one.value] : [],
  );
}

function fits(kind: ValueKind, value: unknown) {
  const number = typeof value === "number" && Number.isFinite(value);
  if (kind === "time") return typeof value === "string" && clock.test(value);
  if (kind !== "duration") return number;
  if (typeof value === "string") return length.test(value);
  return number || isLength(value);
}

const units = ["days", "hours", "minutes", "seconds", "milliseconds"];

function isLength(value: unknown) {
  if (typeof value !== "object" || !value) return false;
  const parts = Object.entries(value);
  return (
    parts.length > 0 &&
    parts.every(
      ([unit, amount]) =>
        units.includes(unit) && Number.isFinite(Number(amount ?? NaN)),
    )
  );
}

// A length of time over several lines goes as a whole, from its colon. With a
// comment in it, it stays: an input has no place for that.
function valuePlace(
  text: string,
  node: unknown,
  key: unknown,
): Span | undefined {
  if (isScalar(node)) {
    if (!node.range || node.tag || text.slice(...ends(node)).includes("\n"))
      return;
    const [start, end] = ends(node);
    return { start, end };
  }
  if (!isMap(node) || !node.range) return;
  const [start, last] = ends(node);
  const end = start + text.slice(start, last).trimEnd().length;
  if (node.flow) return { start, end };

  if (!isScalar(key) || !key.range) return;
  const from = text.indexOf(":", key.range[1]) + 1;
  if (from > start || text.slice(from, end).includes("#")) return;
  return { start: from, end };
}

function ends(node: { range?: [number, number, number] | null }) {
  return [node.range![0], node.range![1]] as const;
}
