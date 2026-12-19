import { mapping } from "../home/action-catalog.ts";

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

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a))
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, i) => equal(value, b[i]))
    );
  if (!mapping(a) || !mapping(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && equal(a[key], b[key]))
  );
}

function keysOf(...configs: Config[]) {
  return new Set(configs.flatMap((config) => Object.keys(config)));
}

export function planMerge(base: Config, local: Config, remote: Config) {
  const conflicts: Conflict[] = [];

  function merge(
    before: Config,
    ours: Config,
    theirs: Config,
    path: string[],
    choose: (conflict: Conflict) => unknown,
  ): Config {
    const entries: [string, unknown][] = [];
    for (const key of keysOf(ours, theirs, before)) {
      const original = field(before, key);
      const left = field(ours, key);
      const right = field(theirs, key);
      let value: unknown;
      // Lists are ordered. Combining edits by index can silently move an action
      // into a different branch after an insertion or a reorder.
      if (mapping(original) && mapping(left) && mapping(right))
        value = merge(original, left, right, [...path, key], choose);
      else if (equal(left, right) || equal(right, original)) value = left;
      else if (equal(left, original)) value = right;
      else
        value = choose({
          path: [...path, key],
          base: original,
          local: left,
          remote: right,
        });
      if (value !== undefined) entries.push([key, value]);
    }
    return Object.fromEntries(entries);
  }

  merge(base, local, remote, [], (conflict) => {
    conflicts.push(conflict);
  });
  return {
    conflicts,
    resolve(choices: Choice[]): Config {
      if (choices.length !== conflicts.length)
        throw new Error("Choose a version for each conflict.");
      let index = 0;
      const result = merge(base, local, remote, [], (conflict) => {
        const choice = choices[index++];
        if (choice !== "local" && choice !== "remote")
          throw new Error("Choose a version for each conflict.");
        return conflict[choice];
      });
      return structuredClone(result);
    },
  };
}

export function editsBetween(local: Config, resolved: Config) {
  const edits: { path: string[]; value: unknown }[] = [];
  function visit(before: Config, after: Config, path: string[]) {
    for (const key of keysOf(before, after)) {
      const left = field(before, key);
      const right = field(after, key);
      const next = [...path, key];
      if (mapping(left) && mapping(right)) visit(left, right, next);
      else if (!equal(left, right)) edits.push({ path: next, value: right });
    }
  }
  visit(local, resolved, []);
  return edits;
}
