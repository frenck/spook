import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";

type Config = Record<string, unknown>;
type Choice = "local" | "remote";
type Conflict = {
  path: string[];
  base: unknown;
  local: unknown;
  remote: unknown;
};

// Configurations contain JSON values. Only an absent key has value undefined.
function field(config: Config, key: string) {
  return Object.hasOwn(config, key) ? config[key] : undefined;
}

// Home Assistant renders variables one at a time. Each template can use
// previously rendered variables, including in an action inside a list.
// Nested mappings keep their iteration order too, observable through
// expressions such as {{ rooms | first }} or a loop over rooms.items().
function ordered(key: string) {
  return key === "variables" || key === "trigger_variables";
}

function sameOrder(left: Config, right: Config) {
  const keys = Object.keys(left);
  const other = Object.keys(right);
  return (
    keys.length === other.length && keys.every((key, i) => key === other[i])
  );
}

function equal(a: unknown, b: unknown, inVariables = false): boolean {
  if (a === b) return true;
  if (Array.isArray(a))
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, i) => equal(value, b[i], inVariables))
    );
  if (!mapping(a) || !mapping(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    (!inVariables || sameOrder(a, b)) &&
    keys.every(
      (key) =>
        Object.hasOwn(b, key) &&
        equal(a[key], b[key], inVariables || ordered(key)),
    )
  );
}

function keysOf(...configs: Config[]) {
  return new Set(configs.flatMap((config) => Object.keys(config)));
}

// Only these hold things that work on their own: the variables, the fields of a
// script, the inputs of a blueprint and the entities of a scene. Anything else
// is one piece. Mixing two edits of the same action could make an action that
// neither of the two people wrote.
const separate = new Set([
  "variables",
  "trigger_variables",
  "fields",
  "use_blueprint",
  "entities",
  "metadata",
]);

function mergeable(path: string[]) {
  return path.length === 1
    ? separate.has(path[0])
    : path.length === 2 && path[0] === "use_blueprint" && path[1] === "input";
}

// Home Assistant reads both spellings as the same thing. As two separate keys,
// one could be combined with the other, which Home Assistant does not accept.
const spellings = [
  ["trigger", "triggers"],
  ["condition", "conditions"],
  ["action", "actions"],
];

function spelledAlike(...configs: Config[]) {
  let result = configs;
  for (const pair of spellings) {
    const used = result.map((config) =>
      pair.filter((key) => Object.hasOwn(config, key)),
    );
    if (used.some((keys) => keys.length > 1)) continue;

    const spelling = used.flat()[0];
    result = result.map((config) =>
      Object.fromEntries(
        Object.entries(config).map(([key, value]) => [
          pair.includes(key) ? spelling : key,
          value,
        ]),
      ),
    );
  }
  return result;
}

// One piece of the configuration. It is taken from one side, never mixed.
type Part = Conflict & { ours: boolean; theirs: boolean };

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  return mapping(value) ? Object.values(value).flatMap(strings) : [];
}

function variableNames(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(variableNames);
  if (!mapping(value)) return [];
  return Object.entries(value).flatMap(([key, item]) =>
    ordered(key) && mapping(item) ? Object.keys(item) : variableNames(item),
  );
}

function changedKeys(before: unknown, after: unknown) {
  if (!mapping(before) || !mapping(after))
    return [before, after].flatMap((value) =>
      mapping(value) ? Object.keys(value) : [],
    );

  const kept = (config: Config, other: Config) =>
    Object.keys(config).filter((key) => Object.hasOwn(other, key));
  const moved =
    kept(before, after).join("\n") !== kept(after, before).join("\n");
  return [...keysOf(before, after)].filter(
    (key) => moved || !equal(field(before, key), field(after, key), true),
  );
}

// What templates elsewhere can use of a part, as far as this side changed it.
function defines({ path, base }: Part, value: unknown): string[] {
  const [key, name] = path;
  if (key === "trigger" || key === "triggers")
    return ["trigger", ...variableNames(base), ...variableNames(value)];
  if (!ordered(key) && key !== "fields") return [];
  return name === undefined ? changedKeys(base, value) : [name];
}

function mentions(value: unknown, names: string[]) {
  if (!names.length) return false;
  return strings(value).some((text) => {
    // A trigger condition names its trigger without a template.
    if (text === "trigger") return names.includes(text);
    if (!/{{|{%/.test(text)) return false;
    const words = new Set(text.match(/[\p{L}\p{N}_]+/gu));
    return names.some((name) => words.has(name));
  });
}

const runMode = new Set(["mode", "max", "max_exceeded"]);

function belong(left: Part, right: Part) {
  const [key, name] = left.path;
  const [other, otherName] = right.path;

  if (runMode.has(key) && runMode.has(other)) return true;
  // The inputs belong to the blueprint they were filled in for.
  if (key === "use_blueprint" && other === "use_blueprint")
    return name !== "input" || otherName !== "input";
  return (
    [key, other].includes("entities") &&
    [key, other].includes("metadata") &&
    (name === undefined || otherName === undefined || name === otherName)
  );
}

// Two parts can each have one new version and still not fit each other.
function touches(local: Part, remote: Part) {
  return (
    belong(local, remote) ||
    mentions(remote.remote, defines(local, local.local)) ||
    mentions(local.local, defines(remote, remote.remote))
  );
}

// Somebody chooses a part, so either of its versions can end up in the result.
function dependsOn(left: Part, right: Part) {
  const uses = (user: Part, source: Part) =>
    mentions(
      [user.local, user.remote],
      [...defines(source, source.local), ...defines(source, source.remote)],
    );
  return belong(left, right) || uses(left, right) || uses(right, left);
}

function contestedParts(parts: Part[]) {
  const contested = new Set(parts.filter((part) => part.ours && part.theirs));
  for (const left of parts.filter((part) => part.ours))
    for (const right of parts.filter((part) => part.theirs))
      if (left !== right && touches(left, right))
        contested.add(left).add(right);

  // A Set also visits what is added on the way.
  for (const chosen of contested)
    for (const part of parts)
      if (part !== chosen && dependsOn(part, chosen)) contested.add(part);
  return contested;
}

export function planMerge(base: Config, local: Config, remote: Config) {
  const [ours, theirs, before] = spelledAlike(local, remote, base);

  function walk(
    before: Config,
    ours: Config,
    theirs: Config,
    path: string[],
    take: (part: Part) => unknown,
  ): Config {
    const entries: [string, unknown][] = [];
    for (const key of keysOf(ours, theirs, before)) {
      const original = field(before, key);
      const left = field(ours, key);
      const right = field(theirs, key);
      const next = [...path, key];
      const inVariables = next.some(ordered);
      // Lists are ordered. Combining edits by index can silently move an action
      // into a different branch after an insertion or a reorder.
      // Resolve an insertion, deletion or reorder of variables as a unit.
      // Merging the keys independently could put a use before its definition.
      const value =
        mergeable(next) &&
        mapping(original) &&
        mapping(left) &&
        mapping(right) &&
        (!inVariables ||
          (sameOrder(original, left) && sameOrder(original, right)))
          ? walk(original, left, right, next, take)
          : take({
              path: next,
              base: original,
              local: left,
              remote: right,
              ours: !equal(left, original, inVariables),
              theirs: !equal(right, original, inVariables),
            });
      if (value !== undefined) entries.push([key, value]);
    }
    return Object.fromEntries(entries);
  }

  const parts: Part[] = [];
  walk(before, ours, theirs, [], (part) => {
    parts.push(part);
  });

  // The same change on both sides is no difference between them.
  const contested = contestedParts(
    parts.filter(
      ({ path, local, remote }) => !equal(local, remote, path.some(ordered)),
    ),
  );
  const conflicts: Conflict[] = parts
    .filter((part) => contested.has(part))
    .map(({ path, base, local, remote }) => ({ path, base, local, remote }));
  return {
    conflicts,
    resolve(choices: Choice[]): Config {
      if (choices.length !== conflicts.length)
        throw new Error(t("Choose a version for each conflict."));
      let index = 0;
      let position = 0;
      const result = walk(before, ours, theirs, [], (part) => {
        if (!contested.has(parts[position++]))
          return part.ours ? part.local : part.remote;
        const choice = choices[index++];
        if (choice !== "local" && choice !== "remote")
          throw new Error(t("Choose a version for each conflict."));
        return part[choice];
      });
      return structuredClone(result);
    },
  };
}

export function sameContent(left: Config, right: Config) {
  return !editsBetween(left, right).length;
}

export function editsBetween(local: Config, resolved: Config) {
  const edits: (
    { path: string[]; value: unknown } | { path: string[]; order: string[] }
  )[] = [];
  function visit(before: Config, after: Config, path: string[]) {
    for (const key of keysOf(before, after)) {
      const left = field(before, key);
      const right = field(after, key);
      const next = [...path, key];
      const inVariables = next.some(ordered);
      if (mapping(left) && mapping(right)) {
        visit(left, right, next);
        // Patch values first, then move the existing YAML pairs with their comments.
        if (inVariables && !sameOrder(left, right))
          edits.push({ path: next, order: Object.keys(right) });
      } else if (!equal(left, right, inVariables))
        edits.push({ path: next, value: right });
    }
  }
  visit(local, resolved, []);
  return edits;
}
