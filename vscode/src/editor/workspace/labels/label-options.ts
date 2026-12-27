import { mapping } from "../../../protocol/values.ts";
import { registryEntry } from "../registry-change.ts";

export type Label = { id: string; name: string };

function labels(value: unknown): Label[] | undefined {
  if (!Array.isArray(value)) return;
  const result = new Map<string, Label>();
  for (const item of value) {
    if (!mapping(item)) return;
    const { id, name } = item;
    if (
      typeof id !== "string" ||
      !/^[\p{L}\p{M}\p{N}_-]+$/u.test(id) ||
      result.has(id) ||
      typeof name !== "string" ||
      !name.trim() ||
      /\p{Cc}/u.test(name)
    )
      return;
    result.set(id, { id, name });
  }
  return [...result.values()];
}

export function labelOptions(value: unknown, id: string) {
  const entry = registryEntry(value, id);
  if (!entry || !mapping(value)) return;
  const current = labels(value.current);
  const available = labels(value.labels);
  if (!current || !available) return;
  const names = new Map(available.map((label) => [label.id, label.name]));
  if (current.some((label) => names.get(label.id) !== label.name)) return;
  return {
    expected: { ...entry, current },
    available,
  };
}

export function sameLabels(value: unknown, selected: Label[]) {
  const actual = labels(value);
  if (!actual || actual.length !== selected.length) return false;
  const names = new Map(actual.map((label) => [label.id, label.name]));
  return selected.every((label) => names.get(label.id) === label.name);
}
