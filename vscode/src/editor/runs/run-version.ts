import { mapping } from "../../protocol/values.ts";
import { sameContent } from "../drafts/merge-plan.ts";

type Config = Record<string, unknown>;

// Home Assistant reads these pairs as the same thing. Saving again writes the
// newer one.
const spellings = new Map([
  ["trigger", "triggers"],
  ["condition", "conditions"],
  ["action", "actions"],
]);
const stepSpellings = new Map([
  ["service", "action"],
  ["platform", "trigger"],
]);

// Where a step has other steps, triggers or conditions in it. All the rest, like
// the data of an event, has names that somebody made up.
const nested = new Set([
  "then",
  "else",
  "default",
  "sequence",
  "parallel",
  "choose",
  "repeat",
  "if",
  "while",
  "until",
  "conditions",
  "and",
  "or",
  "not",
  "triggers",
  "wait_for_trigger",
]);

function respell(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(respell);
  if (!mapping(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      const newer = stepSpellings.get(key);
      return [
        newer && !Object.hasOwn(value, newer) ? newer : key,
        nested.has(key) ? respell(item) : item,
      ];
    }),
  );
}

// These say what it is called and how many runs are kept. A run with another
// one of these did exactly the same.
const cosmetic = new Set(["id", "alias", "description", "trace"]);

function meaning(config: Config): Config {
  return Object.fromEntries(
    Object.entries(config)
      .filter(([key]) => !cosmetic.has(key))
      .map(([key, value]) => {
        const name = spellings.get(key) ?? key;
        const steps = [...spellings.values(), "sequence"].includes(name);
        if (!steps) return [name, value];
        return [name, respell(Array.isArray(value) ? value : [value])];
      }),
  );
}

// Whether a run did something else than what is saved now. A run of a blueprint
// holds what the blueprint made of it, next to what was filled in.
export function anotherVersion(recorded: unknown, saved: Config) {
  if (!mapping(recorded)) return false;
  const { blueprint_inputs: filledIn, config } = recorded;
  const ran =
    Object.hasOwn(saved, "use_blueprint") || mapping(filledIn)
      ? filledIn
      : config;
  // Without what was filled in, it ran before this used a blueprint.
  if (!mapping(ran)) return mapping(config);
  return !sameContent(meaning(ran), meaning(saved));
}
