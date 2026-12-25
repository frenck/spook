import { parse } from "yaml";
import { listText, t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { isPassword } from "../completion/action-fields.ts";
import { display } from "../explore/inspection/attributes.ts";
import { readableKey } from "../home/domain-names.ts";
import type { Entity } from "../home/entities.ts";
import { measures, statesOf } from "../target-insertion/entity-first/states.ts";
import { text } from "../why/facts.ts";
import type { Labels, Speaker } from "../why/speaker.ts";
import type { DryRunQuestion, Field, LookedAt, Run, Trigger } from "./facts.ts";
import type { Pretended } from "./step-words.ts";
import type { RunAnswer } from "./story.ts";
import { written } from "./words.ts";

// Everything somebody can fill in, by its key, the way it was typed.
export type Changed = ReadonlyMap<string, string>;

type Input =
  | { as: "choice"; options: { value: string; label: string }[] }
  | { as: "text"; unit?: string }
  | { as: "password" | "time" | "date" };

export type Value = {
  key: string;
  label: string;
  // The ID, for who has two things with the same name.
  id?: string;
  // Not there for what can only be looked at.
  input?: Input;
  // What the input holds when nobody changed it.
  really: string;
  notes: string[];
  // What a changed one is called: it is only pretended when it is about how
  // the home is.
  filledIn: boolean;
  give?: (question: DryRunQuestion, typed: string) => void;
};

const yesNo = () => [
  { value: "true", label: t("Yes") },
  { value: "false", label: t("No") },
];

// Many languages write 20,5. Home Assistant never does. With three digits it
// can also mean thousands, so that one stays as it is.
const decimal = (typed: string) =>
  /^-?\d+,\d{1,2}$/.test(typed.trim())
    ? typed.trim().replace(",", ".")
    : typed.trim();

function assumed(question: DryRunQuestion, id: string) {
  const all = (question.assume ??= {});
  const known = all[id];
  if (typeof known === "object") return known;
  const made: { state?: string; attributes?: Record<string, unknown> } = {};
  all[id] = made;
  return made;
}

function given(question: DryRunQuestion) {
  const trigger = question.trigger;
  if (trigger && "index" in trigger) return (trigger.data ??= {});
}

// The states an entity can have, when they are known. A sensor that measures
// can have any.
function stateInput(
  state: string,
  entity: Entity | undefined,
  labels: Labels | undefined,
): Input {
  if (!entity) return { as: "text" };
  if (measures(entity)) return { as: "text", unit: entity.unit };
  const known = statesOf(entity);
  if (known.length < 2) return { as: "text" };
  return {
    as: "choice",
    options: [...new Set([...known, state, "unavailable", "unknown"])].map(
      (value) => ({
        value,
        label:
          value === "unavailable"
            ? t("Unavailable")
            : value === "unknown"
              ? t("Unknown")
              : labels?.({ ...entity, state: value }, value) || display(value),
      }),
    ),
  };
}

type Looked<About extends LookedAt["about"]> = Extract<
  LookedAt,
  { about: About }
>;

export type Known = {
  speak: Speaker;
  entities: ReadonlyMap<string, Entity>;
  labels?: Labels;
};

function stateValue(
  id: string,
  state: string,
  { speak, entities, labels }: Known,
): Value {
  return {
    key: "state " + id,
    label: speak.name(id),
    id,
    input: stateInput(state, entities.get(id), labels),
    really: state,
    notes: [],
    filledIn: false,
    give(question, typed) {
      assumed(question, id).state = decimal(typed);
    },
  };
}

// One that follows the clock is not known at another time. It starts empty, so
// how it is now can be filled in as well.
function followsClock(id: string, state: string, known: Known): Value {
  const value = stateValue(id, state, known);
  const { input } = value;
  return {
    ...value,
    input:
      input?.as === "choice"
        ? {
            as: "choice",
            options: [
              { value: "", label: t("Not filled in") },
              ...input.options,
            ],
          }
        : input,
    really: "",
    notes: [
      t(
        "This follows the clock. Fill in how it is at the time you chose. Now: {0}.",
        known.speak.state(id, state),
      ),
    ],
  };
}

function attributeValue(look: Looked<"attribute">, speak: Speaker): Value {
  const { id, attribute, value, pretended } = look;
  // What was pretended and is not there now, has nothing that it really is.
  const held = pretended
    ? look.really
    : value?.known === "all"
      ? value.value
      : undefined;
  const none = held === undefined || held === null;
  const fixed =
    (!none && typeof held === "object") ||
    (!pretended && !!value && (value.known !== "all" || value.cut));
  // The one that people know as a percentage, and Home Assistant does not.
  const isBrightness = attribute === "brightness" && id.startsWith("light.");
  return {
    key: `attribute ${id} ${attribute}`,
    label: speak.name(id) + " · " + display(attribute.replaceAll("_", " "), 60),
    id,
    input: fixed
      ? undefined
      : typeof held === "boolean"
        ? { as: "choice", options: yesNo() }
        : { as: "text" },
    really: none ? "" : fixed ? written(held) : String(held),
    notes: fixed
      ? [t("This one cannot be changed here.")]
      : [
          ...(none ? [t("It does not have this now.")] : []),
          ...(isBrightness ? [t("It goes from 0 to 255.")] : []),
        ],
    filledIn: false,
    give(question, typed) {
      const asked = assumed(question, id);
      asked.attributes = {
        ...asked.attributes,
        // Text stays text. Only what is a number or a yes or no now, or is not
        // there, is read as one.
        [attribute]: typeof held === "string" ? typed : scalar(typed),
      };
    },
  };
}

// What somebody would mean with it in YAML.
function scalar(typed: string): unknown {
  const number = decimal(typed);
  if (/^-?\d+(?:\.\d+)?$/.test(number)) return Number(number);
  if (typed === "true" || typed === "false") return typed === "true";
  return typed;
}

// The selectors whose value is text, also when it looks like something else.
const textual = new Set([
  "area",
  "attribute",
  "color_name",
  "date",
  "datetime",
  "device",
  "entity",
  "floor",
  "icon",
  "label",
  "state",
  "template",
  "text",
  "theme",
  "time",
]);

function fieldOptions(settings: unknown) {
  if (!mapping(settings) || settings.multiple === true) return;
  if (settings.custom_value === true || !Array.isArray(settings.options))
    return;
  const options = settings.options.flatMap((option: unknown) => {
    if (typeof option === "string") return [{ value: option, label: option }];
    const value = mapping(option) ? text(option.value) : undefined;
    return mapping(option) && value
      ? [{ value, label: text(option.label) ?? value }]
      : [];
  });
  return options.length ? options : undefined;
}

function fieldValue(field: Field): Value {
  const { key, name, selector } = field;
  const about = selector?.known === "all" ? selector.value : undefined;
  const [kind, settings] = mapping(about)
    ? (Object.entries(about)[0] ?? [])
    : [];
  const options = kind === "select" ? fieldOptions(settings) : undefined;
  const secret = isPassword(about);
  const isText =
    !!options ||
    (kind !== undefined &&
      textual.has(kind) &&
      !(mapping(settings) && settings.multiple === true));
  const input: Input =
    kind === "boolean" || options
      ? {
          as: "choice",
          options: [
            { value: "", label: t("Not filled in") },
            ...(options ?? yesNo()),
          ],
        }
      : { as: secret ? "password" : "text" };
  const suggested =
    !secret && field.default?.known === "all"
      ? written(field.default.value)
      : undefined;
  return {
    key: "field " + key,
    label: display(name ?? key, 80),
    id: key,
    input,
    really: "",
    notes: [
      ...(field.required ? [t("This one is required.")] : []),
      ...(suggested ? [t("Home Assistant suggests {0}.", suggested)] : []),
    ],
    filledIn: true,
    give(question, typed) {
      (question.variables ??= {})[key] = isText ? typed : fromYaml(typed);
    },
  };
}

function fromYaml(typed: string): unknown {
  try {
    return parse(typed, { logLevel: "error", maxAliasCount: 0 });
  } catch {
    return typed;
  }
}

// The one that starts it. Only there when the answer depends on it.
export const triggerKey = "trigger";

export function triggerName(
  { index, alias, id, platform, enabled, watches }: Trigger,
  speak: Speaker,
) {
  const kind = platform
    ? t("{0} trigger", readableKey(platform))
    : t("Trigger");
  const watched = listText(watches.map(speak.name));
  const about = alias ?? id ?? (watched ? kind + ": " + watched : kind);
  const name = index + 1 + ". " + display(about, 100);
  return enabled === false ? t("{0} (disabled)", name) : name;
}

function triggerChoice(triggers: Trigger[], speak: Speaker): Value {
  return {
    key: triggerKey,
    label: t("Trigger that starts it"),
    input: {
      as: "choice",
      options: [
        { value: "", label: t("No trigger") },
        ...triggers.map((trigger) => ({
          value: String(trigger.index),
          label: triggerName(trigger, speak),
        })),
      ],
    },
    really: "",
    notes: [t("A part of the answer depends on what starts it.")],
    filledIn: true,
    give(question, typed) {
      question.trigger = { index: Number(typed) };
    },
  };
}

// What the run read of its trigger, and nobody gave. A state can be given as
// the state itself. Of anything else Spook does not know what it looks like.
function triggerValues(
  run: Run,
  trigger: Trigger,
  known: Known,
  chosen: string | undefined,
): Value[] {
  const missing = run.trigger?.notGiven ?? [];
  const states = missing.filter(
    (name) => name === "to_state" || name === "from_state",
  );
  if (!states.length) return [];
  const { watches, index } = trigger;
  const values: Value[] = [];
  const several = watches.length > 1;
  if (several)
    values.push({
      key: `trigger ${index} entity_id`,
      label: t("Entity that starts it"),
      input: {
        as: "choice",
        options: [
          { value: "", label: t("Not filled in") },
          ...watches.map((id) => ({ value: id, label: known.speak.name(id) })),
        ],
      },
      really: "",
      notes: [],
      filledIn: true,
      give(question, typed) {
        const data = given(question);
        if (data) data.entity_id = typed;
      },
    });

  const id = several ? chosen : watches[0];
  if (!id) return values;
  for (const name of states) {
    const state = known.entities.get(id)?.state ?? "";
    const input = stateInput(state, known.entities.get(id), known.labels);
    values.push({
      key: `trigger ${index} ${name}`,
      label:
        name === "to_state"
          ? t("{0}, when it starts this", known.speak.name(id))
          : t("{0}, before it starts this", known.speak.name(id)),
      id,
      input:
        input.as === "choice"
          ? {
              as: "choice",
              options: [
                { value: "", label: t("Not filled in") },
                ...input.options,
              ],
            }
          : input,
      really: "",
      notes: [],
      filledIn: true,
      give(question, typed) {
        const data = given(question);
        if (data) data[name] = decimal(typed);
      },
    });
  }
  return values;
}

const timeKey = "clock time";
const dateKey = "clock date";

// The clock is always there: everything can be asked for another time.
function clockValues(clock: { time: string; date: string }): Value[] {
  // One without the other is of today, or at the time it is now.
  const give =
    (part: "date" | "time") => (question: DryRunQuestion, typed: string) => {
      const [date, time] = (
        question.at ?? `${clock.date}T${clock.time}:00`
      ).split("T");
      question.at =
        part === "date" ? `${typed}T${time}` : `${date}T${typed}:00`;
    };
  return [
    {
      key: timeKey,
      label: t("Time in your home"),
      input: { as: "time" },
      really: clock.time,
      notes: [t("Only the clock moves. Your home stays as it is now.")],
      filledIn: false,
      give: give("time"),
    },
    {
      key: dateKey,
      label: t("Date in your home"),
      input: { as: "date" },
      really: clock.date,
      notes: [],
      filledIn: false,
      give: give("date"),
    },
  ];
}

// The clock of the home, the way an input for a time and a date holds it.
export function clockOf(timeZone: string, at: number) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const of = (type: string) => parts.find((part) => part.type === type)?.value;
  return {
    date: `${of("year")}-${of("month")}-${of("day")}`,
    time: `${of("hour")}:${of("minute")}`,
  };
}

// What the walk read, each thing once, and what else there is to fill in. The
// ones somebody changed before stay, also when this walk did not need them.
export function valuesOf(
  answer: RunAnswer,
  known: Known,
  changed: Changed,
  before: Value[],
): Value[] {
  const { run, triggers } = answer;
  const { speak } = known;
  const values = new Map<string, Value>();
  const add = (value: Value) => {
    const same = values.get(value.key);
    if (same) return same;
    values.set(value.key, value);
    return value;
  };

  // What starts it goes first: what else is filled in can be about that.
  if (triggers.length && (run.asksForTrigger || changed.has(triggerKey)))
    add(triggerChoice(triggers, speak));
  const chosen = triggers.find(
    ({ index }) => String(index) === changed.get(triggerKey),
  );
  if (chosen) {
    const prefix = `trigger ${chosen.index} `;
    // What is given is no longer missing, and stays all the same.
    before
      .filter(({ key }) => key.startsWith(prefix) && changed.has(key))
      .forEach(add);
    const about = changed.get(prefix + "entity_id");
    triggerValues(run, chosen, known, about).forEach(add);
  }

  answer.fields.map(fieldValue).forEach(add);

  for (const look of run.lookedAt) {
    if (look.about === "clock") continue;
    if (look.about === "attribute") {
      add(attributeValue(look, speak));
      continue;
    }
    const { id } = look;
    if (look.about === "missing") {
      add({
        key: "missing " + id,
        label: display(id),
        id,
        really: "",
        notes: [t("Home Assistant does not have this one.")],
        filledIn: false,
      });
      continue;
    }
    if (look.about === "all_attributes") {
      add({
        key: "attributes " + id,
        label: speak.name(id),
        id,
        really: "",
        notes: [t("It looked at all of its attributes.")],
        filledIn: false,
      });
      continue;
    }
    const now =
      look.about === "state"
        ? (look.really ?? look.state)
        : answer.entities.get(id)?.state;
    if (now === undefined) continue;
    const follows =
      (look.about === "state" || look.about === "since") && look.ofNow;
    const value = add(
      follows ? followsClock(id, now, known) : stateValue(id, now, known),
    );
    if (look.about === "since" && !look.pretended) {
      const since = t("It is like this since {0}.", speak.moment(look.since));
      if (!value.notes.includes(since)) value.notes.push(since);
    }
  }

  for (const value of before) {
    if (!changed.has(value.key) || /^(?:clock |field |trigger)/.test(value.key))
      continue;
    add({
      ...value,
      notes: value.filledIn
        ? value.notes
        : [t("The answer did not need this one.")],
    });
  }
  return [
    ...values.values(),
    ...clockValues(clockOf(answer.timeZone, answer.askedAt)),
  ];
}

// Puts what somebody filled in into the question.
export function fillIn(
  question: DryRunQuestion,
  values: Value[],
  changed: Changed,
) {
  for (const value of values) {
    const typed = changed.get(value.key);
    if (typed !== undefined) value.give?.(question, typed);
  }
}

// What of the answer rests on something that is not really so.
export function pretendedIn(question: DryRunQuestion): Pretended {
  function about(id: string) {
    const asked = question.assume?.[id];
    return typeof asked === "string" ? { state: asked } : asked;
  }
  return {
    state: (id) => about(id)?.state !== undefined,
    attribute: (id, name) => Object.hasOwn(about(id)?.attributes ?? {}, name),
    time: question.at !== undefined,
  };
}
