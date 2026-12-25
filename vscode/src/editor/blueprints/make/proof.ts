import { t } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import { sameContent } from "../../drafts/merge-plan.ts";
import type { BlueprintKind } from "../catalog.ts";
import type { NewBlueprint } from "./blueprint.ts";
import { writtenOut } from "./jinja.ts";
import { variablesAt } from "./scope.ts";
import { blueprintConfig, type Source } from "./source.ts";

type Config = Record<string, unknown>;

// What an automation or script is once it uses the blueprint. The name and what
// it is for stay with it.
export function useOf(
  { config }: Source,
  path: string,
  made: NewBlueprint,
): Config {
  return {
    ...pick(config, "alias"),
    ...pick(config, "description"),
    use_blueprint: { path, input: made.values },
  };
}

function pick(config: Config, key: string) {
  return Object.hasOwn(config, key) ? { [key]: config[key] } : {};
}

// The blueprint, filled in with the values of now. The same way as Home
// Assistant does it, for when there is no home to ask.
export function filledIn(
  source: Source,
  made: NewBlueprint,
): Config | undefined {
  const read = blueprintConfig(made.text);
  if (!read || !mapping(read.blueprint)) return;
  const { blueprint: _, ...body } = read;
  let missing = false;

  function fill(value: unknown): unknown {
    if (typeof value === "symbol") {
      const name = value.description ?? "";
      if (!Object.hasOwn(made.values, name)) missing = true;
      return made.values[name];
    }
    if (Array.isArray(value)) return value.map(fill);
    if (!mapping(value)) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, fill(item)]),
    );
  }

  const filled = fill(body) as Config;
  if (missing) return;
  const { use_blueprint: __, ...own } = useOf(source, "", made);
  return { ...filled, ...own };
}

const older: Record<string, string> = {
  trigger: "triggers",
  condition: "conditions",
  action: "actions",
};

// Home Assistant gives the settings of a blueprint their newer names.
function newer(config: Config, kind: BlueprintKind): Config {
  if (kind === "script") return config;
  return Object.fromEntries(
    Object.entries(config).map(([key, value]) => [older[key] ?? key, value]),
  );
}

// The added variables, taken out again. Not when one is missing, has another
// value, or comes after the variables that can need it.
function withoutVariables(
  filled: Config,
  original: Config,
  made: NewBlueprint,
) {
  const rest = { ...filled };
  const left = new Map(made.variables);
  for (const setting of ["trigger_variables", "variables"]) {
    const variables = rest[setting];
    if (!mapping(variables)) continue;
    const entries = Object.entries(variables);
    while (entries.length && left.has(entries[0][0])) {
      const [name, value] = entries[0];
      if (left.get(name) !== value) return;
      left.delete(name);
      entries.shift();
    }
    if (entries.length || Object.hasOwn(original, setting))
      rest[setting] = Object.fromEntries(entries);
    else delete rest[setting];
  }
  if (!left.size) return rest;
}

// Which of the added variables Home Assistant has for what is there.
function reachOf(filled: Config, made: NewBlueprint) {
  const early = mapping(filled.trigger_variables)
    ? filled.trigger_variables
    : {};
  const triggers = new Map(
    [...made.variables].filter(([name]) => Object.hasOwn(early, name)),
  );
  return { triggers, run: made.variables, none: new Map<string, string>() };
}

// The blueprint with the values of now has to do the same as what it was made
// from. It only may have more variables, and use those in its templates.
export function doesTheSame(
  source: Source,
  made: NewBlueprint,
  filled: Config,
) {
  const { kind } = source;
  const original = newer(source.config, kind);
  const reach = reachOf(filled, made);
  const rest = withoutVariables(newer(filled, kind), original, made);
  if (!rest) return false;

  function plain(value: unknown, keys: string[]): unknown {
    if (typeof value === "string")
      return writtenOut(value, reach[variablesAt(keys)], made.variables);
    if (Array.isArray(value)) return value.map((item) => plain(item, keys));
    if (!mapping(value)) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        plain(item, [...keys, key]),
      ]),
    );
  }
  return sameContent(plain(rest, []) as Config, plain(original, []) as Config);
}

export const doesOther = () =>
  t(
    "Spook filled in the blueprint with the values of now, and it does not do the same as what you have. So Spook does not save it.",
  );
