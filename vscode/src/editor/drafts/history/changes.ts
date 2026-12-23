import { countText, t } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import type { DocumentKind, ManagedDocument } from "../draft.ts";
import { editsBetween } from "../merge-plan.ts";

type Config = ManagedDocument["config"];

// A key at the top of the document, and how many of its parts changed.
export type Change = { key: string; count?: number };

const shownKeys = 4;

function same(before: unknown, after: unknown, key = "value") {
  return editsBetween({ [key]: before }, { [key]: after }).length === 0;
}

// Home Assistant takes one trigger, condition or action without a list too.
function parts(value: unknown) {
  if (Array.isArray(value)) return value;
  return mapping(value) ? [value] : undefined;
}

// Only counts what is certain. In a list that got longer or shorter and also
// changed elsewhere, nobody can tell which part became which.
function countParts(before: unknown[], after: unknown[]) {
  if (before.length === after.length)
    return before.filter((part, index) => !same(part, after[index])).length;

  const [short, long] =
    before.length < after.length ? [before, after] : [after, before];
  let start = 0;
  while (start < short.length && same(short[start], long[start])) start++;
  let end = 0;
  while (
    end < short.length - start &&
    same(short.at(-1 - end), long.at(-1 - end))
  )
    end++;
  return start + end === short.length ? long.length - short.length : undefined;
}

function countKeys(before: Config, after: Config) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((key) => !same(before[key], after[key])).length;
}

function countChanges(key: string, before: unknown, after: unknown) {
  if (key === "entities" || key === "fields")
    return mapping(before) && mapping(after)
      ? countKeys(before, after)
      : undefined;
  if (!Object.hasOwn(names, key)) return;

  const left = parts(before);
  const right = parts(after);
  return left && right && countParts(left, right);
}

const names: Record<string, readonly [string, string]> = {
  trigger: ["{0} trigger", "{0} triggers"],
  triggers: ["{0} trigger", "{0} triggers"],
  condition: ["{0} condition", "{0} conditions"],
  conditions: ["{0} condition", "{0} conditions"],
  action: ["{0} action", "{0} actions"],
  actions: ["{0} action", "{0} actions"],
  sequence: ["{0} action", "{0} actions"],
  views: ["{0} view", "{0} views"],
  entities: ["{0} entity", "{0} entities"],
  fields: ["{0} field", "{0} fields"],
};

export function changesBetween(before: Config, after: Config): Change[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys]
    .filter((key) => !same(before[key], after[key], key))
    .map((key) => {
      const count = countChanges(key, before[key], after[key]);
      return count ? { key, count } : { key };
    });
}

export function changesText(changes: Change[]) {
  if (!changes.length) return t("Only comments or formatting changed");

  const texts = changes
    .slice(0, shownKeys)
    .map(({ key, count }) =>
      count && Object.hasOwn(names, key)
        ? countText(count, ...names[key])
        : key,
    );
  if (changes.length > shownKeys)
    texts.push(t("{0} more", changes.length - shownKeys));
  return t("Changed: {0}", texts.join(", "));
}

// What the item calls itself, to find it back after it was deleted.
export function configName(config: Config, kind: DocumentKind) {
  const name =
    config[
      kind === "dashboard" ? "title" : kind === "scene" ? "name" : "alias"
    ];
  return typeof name === "string" && name.trim() ? name.trim() : undefined;
}
