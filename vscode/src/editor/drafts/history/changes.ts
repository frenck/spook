import { countText, t } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import type { DocumentKind, ManagedDocument } from "../draft.ts";
import { nameField } from "../kinds.ts";
import { editsBetween } from "../merge-plan.ts";

export type Config = ManagedDocument["config"];

type Counts = {
  // How many of its parts say something else now.
  count?: number;
  added?: number;
  removed?: number;
  // How many are the same as before, in another place of the list.
  moved?: number;
};

// A key at the top of the document, and what happened to its parts. Without a
// count, it changed and there is no telling how much.
export type Change = { key: string } & Counts;

const shownKeys = 4;

// Comparing every part with every other one takes too long in a huge list.
const comparedPairs = 10_000;

function same(before: unknown, after: unknown, key = "value") {
  return editsBetween({ [key]: before }, { [key]: after }).length === 0;
}

// Home Assistant takes one trigger, condition or action without a list too.
function parts(value: unknown): unknown[] | undefined {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return Array.from<unknown>(value);
  return mapping(value) ? [value] : undefined;
}

// Leaves the parts out that both lists have, in the longest order they share.
// What is left between two of those belongs together, like the lines between
// two equal ones in a difference.
function gaps(before: unknown[], after: unknown[]) {
  const equal = before.map((part) => after.map((other) => same(part, other)));
  const longest = Array.from({ length: before.length + 1 }, () =>
    new Array<number>(after.length + 1).fill(0),
  );
  for (let i = before.length - 1; i >= 0; i--)
    for (let j = after.length - 1; j >= 0; j--)
      longest[i][j] = equal[i][j]
        ? longest[i + 1][j + 1] + 1
        : Math.max(longest[i + 1][j], longest[i][j + 1]);

  type Gap = { before: unknown[]; after: unknown[] };
  let gap: Gap = { before: [], after: [] };
  const found = [gap];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && equal[i][j]) {
      gap = { before: [], after: [] };
      found.push(gap);
      i++;
      j++;
    } else if (
      j === after.length ||
      (i < before.length && longest[i + 1][j] >= longest[i][j + 1])
    )
      gap.before.push(before[i++]);
    else gap.after.push(after[j++]);
  }
  return found;
}

// What a part does and to whom. Undefined for parts that do not say, like a
// choice between other actions.
function purpose(part: unknown) {
  if (!mapping(part)) return;
  const does =
    part.action ??
    part.service ??
    part.trigger ??
    part.platform ??
    part.condition;
  if (typeof does !== "string") return;
  return JSON.stringify([does, part.target, part.entity_id]);
}

// Takes the parts out that still do the same to the same, and only once in
// both. Those are the same part with other details.
function takeChanged(gap: { before: unknown[]; after: unknown[] }) {
  const before = gap.before.map(purpose);
  const after = gap.after.map(purpose);
  const once = (list: (string | undefined)[], one: string) =>
    list.indexOf(one) >= 0 && list.indexOf(one) === list.lastIndexOf(one);
  const changed = new Set(
    before.filter((one) => one && once(before, one) && once(after, one)),
  );
  gap.before = gap.before.filter((_, index) => !changed.has(before[index]));
  gap.after = gap.after.filter((_, index) => !changed.has(after[index]));
  return changed.size;
}

// Only counts what is certain. Where one part became two others, there is no
// telling which part became which.
function countParts(before: unknown[], after: unknown[]): Counts | undefined {
  let start = 0;
  const short = Math.min(before.length, after.length);
  while (start < short && same(before[start], after[start])) start++;
  let end = 0;
  while (end < short - start && same(before.at(-1 - end), after.at(-1 - end)))
    end++;

  const left = before.slice(start, before.length - end);
  const right = after.slice(start, after.length - end);
  if (!left.length || !right.length)
    return { added: right.length, removed: left.length };
  if (left.length * right.length > comparedPairs) return;

  const between = gaps(left, right);
  let moved = 0;
  for (const gap of between)
    gap.before = gap.before.filter((part) => {
      for (const other of between) {
        const index = other.after.findIndex((one) => same(part, one));
        if (index < 0) continue;
        other.after.splice(index, 1);
        moved++;
        return false;
      }
      return true;
    });

  const counts = { count: 0, added: 0, removed: 0, moved };
  for (const gap of between) {
    counts.count += takeChanged(gap);
    const { before: was, after: is } = gap;
    if (was.length === is.length) counts.count += was.length;
    else if (!was.length) counts.added += is.length;
    else if (!is.length) counts.removed += was.length;
    else return;
  }
  return counts;
}

function countKeys(before: Config, after: Config): Counts {
  const inBoth = Object.keys(before).filter((key) => Object.hasOwn(after, key));
  return {
    count: inBoth.filter((key) => !same(before[key], after[key])).length,
    added: Object.keys(after).length - inBoth.length,
    removed: Object.keys(before).length - inBoth.length,
  };
}

function countChanges(key: string, before: unknown, after: unknown) {
  if (key === "entities" || key === "fields") {
    const [left, right] = [before ?? {}, after ?? {}];
    return mapping(left) && mapping(right) ? countKeys(left, right) : undefined;
  }
  if (!Object.hasOwn(names, key)) return;

  const left = parts(before);
  const right = parts(after);
  return left && right && countParts(left, right);
}

const names: Record<string, readonly [string, string]> = {
  // "{0} trigger" is there already, for a kind of trigger like "State trigger".
  triggers: ["1 trigger", "{0} triggers"],
  conditions: ["1 condition", "{0} conditions"],
  actions: ["{0} action", "{0} actions"],
  sequence: ["{0} action", "{0} actions"],
  views: ["{0} view", "{0} views"],
  entities: ["{0} entity", "{0} entities"],
  fields: ["{0} field", "{0} fields"],
  // In a file, more than one of them can change.
  automation: ["{0} automation", "{0} automations"],
  script: ["{0} script", "{0} scripts"],
  // A file with a list of anything else.
  items: ["{0} item", "{0} items"],
};

// Home Assistant reads both spellings as the same thing.
const spellings: Record<string, string> = {
  trigger: "triggers",
  condition: "conditions",
  action: "actions",
};

function spelledAlike(config: Config): Config {
  return Object.fromEntries(
    Object.entries(config).map(([key, value]) => {
      const full = Object.hasOwn(spellings, key) ? spellings[key] : key;
      return [full !== key && Object.hasOwn(config, full) ? key : full, value];
    }),
  );
}

export function changesBetween(before: Config, after: Config): Change[] {
  const [old, now] = [spelledAlike(before), spelledAlike(after)];
  const keys = new Set([...Object.keys(old), ...Object.keys(now)]);
  return [...keys]
    .filter((key) => !same(old[key], now[key], key))
    .flatMap((key) => {
      const counts = countChanges(key, old[key], now[key]);
      if (!counts) return [{ key }];

      // An empty list says the same as no list, and one part the same as a
      // list with only that part.
      const told = Object.entries(counts).filter(([, count]) => count);
      return told.length ? [{ key, ...Object.fromEntries(told) }] : [];
    });
}

// The name of a key is what a person wrote. Only what looks like a name of Home
// Assistant is told, so a sentence never reads as one of ours.
const isName = (key: string) => /^[a-z][a-z0-9_]{0,30}$/.test(key);

export function changesText(changes: Change[]) {
  if (!changes.length) return t("Only comments or formatting changed");

  const named = changes.filter(({ key }) => isName(key)).slice(0, shownKeys);
  const list = (how: keyof Counts) =>
    named.flatMap((change) => {
      const count = change[how];
      if (count && Object.hasOwn(names, change.key))
        return countText(count, ...names[change.key]);
      const counted = change.added || change.removed || change.moved;
      return how === "count" && !counted ? change.key : [];
    });

  const changed = list("count");
  const more = changes.length - named.length;
  if (more)
    changed.push(
      named.length ? t("{0} more", more) : countText(more, ...names.items),
    );
  const told: [string[], (what: string) => string][] = [
    [changed, (what) => t("Changed: {0}", what)],
    [list("added"), (what) => t("Added: {0}", what)],
    [list("removed"), (what) => t("Removed: {0}", what)],
    [list("moved"), (what) => t("Moved: {0}", what)],
  ];
  return told
    .filter(([what]) => what.length)
    .map(([what, say]) => say(what.join(", ")))
    .join(" · ");
}

// What the item calls itself, to find it back after it was deleted.
export function configName(config: Config, kind: DocumentKind) {
  const name = config[nameField(kind)];
  return typeof name === "string" && name.trim() ? name.trim() : undefined;
}
