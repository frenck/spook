import { visit } from "yaml";

import { readableKey } from "../../home/domain-names.ts";
import { builtin } from "../../scripts/inputs/plan.ts";
import type { TargetKind } from "../../targets/target-registry.ts";
import { possibleNames } from "../../templates/template-names.ts";
import { variableDeclarations } from "../../variables/variable-scope.ts";
import type { Candidate, Home } from "./candidates.ts";
import { isTemplate } from "./jinja.ts";
import { translatedName } from "./names.ts";
import type { Source } from "./source.ts";

// A candidate that becomes an input, under a name of its own.
export type Input = { candidate: Candidate; id: string; name: string };

// What the home can say about something. Without a connection, nothing.
export type Details = Home & {
  name(kind: TargetKind, id: string): string | undefined;
  deviceClass(entity: string): string | undefined;
  unit(entity: string): string | undefined;
  // The integration of a device, when there is only one.
  integration(device: string): string | undefined;
  // What Home Assistant calls the entities of a domain, or those of one device
  // class, in the language of the user.
  entityKind(domain: string, deviceClass?: string): string | undefined;
};

// YAML reads these as something else than a name.
const notNames = ["on", "off", "yes", "no", "y", "n", "null", "input"];

// The names that mean something in this automation or script already. An input
// can end up as a variable, and must not take the place of one of those.
export function takenNames({ root, kind, text }: Source) {
  const taken = new Set([...builtin, ...notNames]);
  for (const { name } of variableDeclarations(root, kind)) taken.add(name);
  visit(root, {
    Scalar(_, { value, range }) {
      if (!isTemplate(value) || !range) return;
      const names = possibleNames(text.slice(range[0], range[1]), value);
      for (const name of names) taken.add(name);
    },
  });
  return taken;
}

const fieldIds: Record<string, string> = {
  after: "start_time",
  before: "end_time",
  at: "time",
  for: "duration",
  brightness_pct: "brightness",
  target_temp_high: "highest_temperature",
  target_temp_low: "lowest_temperature",
};

// What it is, never what it is called in this home: the next home has another.
function baseId({ kind, value, field, about }: Candidate, home?: Details) {
  if (kind === "entity") {
    const id = String(value);
    if (!id.includes(".")) return "entity";
    const [domain] = id.split(".");
    const deviceClass = home?.deviceClass(id);
    return deviceClass && /^(?:binary_)?sensor$/.test(domain)
      ? deviceClass + "_sensor"
      : idOf(domain) || "entity";
  }
  if (kind === "threshold") {
    const deviceClass = about.length === 1 && home?.deviceClass(about[0]);
    const limit = field === "number" ? "limit" : field;
    return deviceClass ? deviceClass + "_" + limit : limit;
  }
  if (kind === "secret" || kind === "time" || kind === "duration")
    return fieldIds[field] ?? (idOf(field) || kind);
  return fieldIds[field] ?? kind;
}

// The first free one: light, light_2, light_3.
function freeId(base: string, taken: ReadonlySet<string>) {
  let id = base;
  for (let i = 2; taken.has(id); i++) id = base + "_" + i;
  return id;
}

export function suggestedInputs(
  candidates: Candidate[],
  taken: ReadonlySet<string>,
  home?: Details,
): Input[] {
  const inputs: Input[] = [];
  for (const candidate of candidates)
    inputs.push(suggestedInput(candidate, inputs, taken, home));
  return inputs;
}

function suggestedInput(
  candidate: Candidate,
  others: Input[],
  taken: ReadonlySet<string>,
  home?: Details,
): Input {
  const english = baseId(candidate, home);
  const base = translatedName(candidate, home) ?? readableKey(english);

  // The name and the ID have the same number: Light 2 is light_2.
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base} ${i}`;
    // A name in Japanese or Chinese can have no letter that fits in an ID.
    const id = idOf(name) || (i === 1 ? english : `${english}_${i}`);
    const isTaken =
      taken.has(id) ||
      others.some((other) => other.id === id || other.name === name);
    if (!isTaken) return { candidate, id, name };
  }
}

// The ID that goes with a name. Letters that cannot be in one
// are left out, and an ID has to start with a letter.
export function idOf(name: string) {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll("ß", "ss")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[_\d]+|_+$/g, "");
}

export function renamed(
  inputs: Input[],
  own: Input,
  name: string,
  taken: ReadonlySet<string>,
): Input {
  const used = new Set(taken);
  for (const input of inputs) if (input !== own) used.add(input.id);
  return { ...own, name, id: freeId(idOf(name) || own.id, used) };
}

const box = { mode: "box", step: "any" };

// What somebody picks the value with. Only as narrow as Spook is sure of.
export function selectorOf(
  { kind, value, field, about }: Candidate,
  home?: Details,
): Record<string, unknown> {
  switch (kind) {
    case "entity": {
      const id = String(value);
      if (!id.includes(".")) return { entity: null };
      const deviceClass = home?.deviceClass(id);
      const filter = {
        domain: id.split(".")[0],
        ...(deviceClass && { device_class: deviceClass }),
      };
      return { entity: { filter: [filter] } };
    }
    case "device": {
      const integration = home?.integration(String(value));
      return { device: integration ? { filter: [{ integration }] } : null };
    }
    case "duration": {
      if (typeof value === "number")
        return { number: { min: 0, ...box, unit_of_measurement: "seconds" } };
      const units = typeof value === "object" && value ? value : {};
      const shown = {
        ...("days" in units && { enable_day: true }),
        ...("milliseconds" in units && { enable_millisecond: true }),
      };
      return { duration: Object.keys(shown).length ? shown : null };
    }
    case "brightness":
      return field === "brightness_pct"
        ? { number: { min: 0, max: 100, unit_of_measurement: "%" } }
        : { number: { min: 0, max: 255 } };
    case "temperature":
      return { number: box };
    case "threshold": {
      const unit = about.length === 1 && home?.unit(about[0]);
      return { number: { ...box, ...(unit && { unit_of_measurement: unit }) } };
    }
    case "secret":
      return { text: { type: "password" } };
    default:
      return { [kind]: null };
  }
}
