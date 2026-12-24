import { displayName } from "../../connection/home.ts";
import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { needsStates, selectorCandidates } from "../blueprints/candidates.ts";
import { yaml } from "../blueprints/pick-input.ts";
import { check } from "../blueprints/values.ts";
import {
  fieldDetail,
  selectorKind,
  selectorOptions,
} from "../completion/action-fields.ts";
import type { HomeData } from "../home/home-data.ts";

// The fields of a script, for somebody who is about to run it. What can be
// picked is picked, and everything else is typed. Nothing in here is kept.

export type Way = "pick" | "text" | "number" | "time" | "yaml";

export type ScriptField = {
  key: string;
  name: string;
  about: string;
  required: boolean;
  way: Way;
  multiple: boolean;
  // Typed without anybody seeing it, and never shown.
  secret: boolean;
  selector: Record<string, unknown>;
  // The default of the script, or else its example.
  start?: { value: unknown; example: boolean };
};

export type Choice = {
  value: unknown;
  label: string;
  description?: string;
  detail?: string;
};

// What there is to pick from. A home without a match is something else than a
// home that could not be read.
export type Choices = { choices: Choice[] } | { none: "nothing" | "unread" };

// What somebody gave for one field. Without a value it is not sent.
export type Given = { value?: unknown; shown?: string };

const templated = /\{[{%#]/;

export function isTemplate(value: unknown) {
  return typeof value === "string" && templated.test(value);
}

function oneLine(value: unknown) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function wayOf(
  type: string | undefined,
  settings: Record<string, unknown>,
  start: unknown,
): Way {
  if (type === "boolean" || selectorKind({ [type ?? ""]: settings }))
    return "pick";
  if (type === "select") {
    const some = Array.isArray(settings.options) && settings.options.length;
    // A list cannot take what is not in it.
    return some && settings.custom_value !== true ? "pick" : "yaml";
  }
  if (type === "number" || type === "time") return type;
  if (type !== "text" && type !== "template") return "yaml";

  // An input box has one line. YAML can write a line break in it.
  const lines = typeof start === "string" && /[\r\n]/.test(start);
  return settings.multiple === true || lines ? "yaml" : "text";
}

export function scriptField(
  key: string,
  metadata: Record<string, unknown>,
): ScriptField {
  const { selector: found, example } = metadata;
  const initial = metadata.default;
  const selector = mapping(found) ? found : {};
  const { type, settings } = settingsOf(selector);
  const start =
    initial != null
      ? { value: initial, example: false }
      : example != null && example !== ""
        ? { value: example, example: true }
        : undefined;
  return {
    key,
    name: oneLine(metadata.name) || key,
    about: oneLine(metadata.description),
    required: metadata.required === true,
    way: wayOf(type, settings, start?.value),
    multiple: settings.multiple === true,
    secret: type === "text" && settings.type === "password",
    selector,
    start,
  };
}

// The first text in the input box.
export function startText({ way, start }: ScriptField): string {
  if (!start) return "";
  const { value, example } = start;
  if (way !== "yaml")
    return typeof value === "object" ? JSON.stringify(value) : String(value);
  // An example is always a text, and it shows how to write the value.
  if (example && typeof value === "string" && !/[\r\n]/.test(value))
    return value;
  return JSON.stringify(value);
}

function timeOf(typed: string) {
  const parts = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(typed.trim());
  if (!parts) return;
  const [, hours, minutes, seconds = "00"] = parts;
  if (+hours > 23 || +minutes > 59 || +seconds > 59) return;
  return [hours.padStart(2, "0"), minutes, seconds].join(":");
}

const digits = /^[-+.\de]+$/i;

function numberOf(typed: string, settings: Record<string, unknown>) {
  const value = digits.test(typed.trim()) ? Number(typed) : NaN;
  const { min, max } = settings;
  if (
    !Number.isFinite(value) ||
    (typeof min === "number" && value < min) ||
    (typeof max === "number" && value > max)
  )
    return;
  return value;
}

// Everything somebody reads of a value is on one line. The value itself is
// never cut.
const longest = 120;

function shownAs(value: unknown) {
  const text = oneLine(
    typeof value === "string" ? value : JSON.stringify(value),
  );
  return text.length > longest ? text.slice(0, longest) + "…" : text;
}

function settingsOf(selector: Record<string, unknown>) {
  const [type, raw] = Object.entries(selector)[0] ?? [];
  return { type, settings: mapping(raw) ? raw : {} };
}

// What the selector of the field does not take, in the words blueprints have
// for it. A template is a text like any other here.
function problemIn(selector: Record<string, unknown>, value: unknown) {
  const { type, settings } = settingsOf(selector);
  if (!type) return;
  const multiple = settings.multiple === true;
  if (multiple && !Array.isArray(value))
    return t("This input expects a list of values.");

  for (const one of multiple && Array.isArray(value) ? value : [value]) {
    const problem = check(type, settings, one);
    if (problem) return problem;
  }
}

// What was typed as the value to send, or why it cannot be sent.
export function readField(
  field: ScriptField,
  typed: string,
): { given: Given } | { problem: string } {
  const { way, required, secret, selector } = field;
  const nothing = way === "text" ? !typed : !typed.trim();
  if (nothing)
    return required ? { problem: t("Enter a value.") } : { given: {} };

  const given = (value: unknown, shown = shownAs(value)) => {
    const problem = problemIn(selector, value);
    return problem
      ? { problem }
      : { given: { value, shown: secret ? undefined : shown } };
  };
  if (way === "text") return given(typed);
  if (way === "number") {
    const value = numberOf(typed, settingsOf(selector).settings);
    return value === undefined
      ? { problem: t("Enter a number within the allowed range.") }
      : given(value);
  }
  if (way === "time") {
    const value = timeOf(typed);
    return value === undefined
      ? { problem: t("Enter a time, like 07:30.") }
      : given(value);
  }

  const read = yaml(typed);
  if (!read)
    return {
      problem: t("Enter valid YAML without tags, anchors or aliases."),
    };
  // As YAML would write it: "5" is another value than 5.
  return given(read.value, shownAs(JSON.stringify(read.value)));
}

export async function fieldChoices(
  { selector }: ScriptField,
  home: HomeData,
): Promise<Choices> {
  const kind = selectorKind(selector);
  if (!kind) {
    const { type, settings } = settingsOf(selector);
    const options = selectorOptions(
      type === "select"
        ? { select: { ...settings, multiple: false } }
        : selector,
    );
    return {
      choices: options.map(({ value, label, type }): Choice => {
        if (type === "boolean")
          return value === "true"
            ? { value: true, label: t("Yes") }
            : { value: false, label: t("No") };
        return {
          value: type === "number" ? Number(value) : value,
          label: displayName(label, value),
          description: label && label !== value ? value : undefined,
        };
      }),
    };
  }

  const { settings } = settingsOf(selector);
  const [registry, states] = await Promise.all([
    home.targets(),
    needsStates(kind, settings) ? home.entities().catch(() => undefined) : [],
  ]);
  // Entities have a state, also in a home that does not tell its registry.
  if (!states || (kind !== "entity" && !registry)) return { none: "unread" };

  const found = selectorCandidates(registry, states, settings, kind);
  if (!found.length)
    return { none: registry && !registry.complete ? "unread" : "nothing" };

  const names = new Map<string, number>();
  for (const { id, name } of found) {
    const label = displayName(name, id);
    names.set(label, (names.get(label) ?? 0) + 1);
  }
  return {
    choices: found.map(({ id, name, detail }) => {
      const label = displayName(name, id);
      const clear = kind !== "entity" && names.get(label) === 1;
      return {
        value: id,
        label,
        description: clear || label === id ? undefined : id,
        detail: detail || undefined,
      };
    }),
  };
}

// A value somebody picked. Two things with the same name get their ID too.
export function pickedChoice(choices: Choice[], multiple: boolean): Given {
  if (!choices.length) return {};
  const shown = choices.map(({ label, description }) =>
    description ? `${label} (${description})` : label,
  );
  return multiple
    ? { value: choices.map(({ value }) => value), shown: shown.join(", ") }
    : { value: choices[0].value, shown: shown[0] };
}

// What the box says about the field, next to its name.
export function fieldHint(field: ScriptField): string {
  const { about, required, way, selector } = field;
  return [
    about,
    way !== "pick" && fieldDetail(selector),
    !required && t("Optional"),
  ]
    .filter(Boolean)
    .join(" · ");
}

// What the script gets, for the question before it runs. A line for each
// value, in the order of the script, and what was left empty.
export function valueLines(fields: ScriptField[], given: Map<string, Given>) {
  const lines: string[] = [];
  const empty: string[] = [];
  for (const { key, name, secret } of fields) {
    const { value, shown } = given.get(key) ?? {};
    if (value === undefined) empty.push(name);
    else if (secret) lines.push(t("{0}: filled in, and not shown here", name));
    else lines.push(t("{0}: {1}", name, shown ?? ""));
  }
  if (empty.length) lines.push(t("Left empty: {0}", empty.join(", ")));
  return lines;
}
