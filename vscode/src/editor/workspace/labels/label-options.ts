import { mapping } from "../../../protocol/values.ts";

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
      /[\p{Cc}\p{Cf}]/u.test(name)
    )
      return;
    result.set(id, { id, name });
  }
  return [...result.values()];
}

export function labelOptions(value: unknown, id: string) {
  if (!mapping(value) || value.entity_id !== id) return;
  const { key, registry_id, revision } = value;
  if (
    typeof key !== "string" ||
    !key ||
    typeof registry_id !== "string" ||
    !registry_id ||
    typeof revision !== "string" ||
    !revision
  )
    return;
  const current = labels(value.current);
  const available = labels(value.labels);
  if (!current || !available) return;
  const names = new Map(available.map((label) => [label.id, label.name]));
  if (current.some((label) => names.get(label.id) !== label.name)) return;
  return {
    expected: { entity_id: id, key, registry_id, revision, current },
    available,
  };
}

export function labelsConfirmed(value: unknown, id: string, selected: Label[]) {
  if (!mapping(value) || value.entity_id !== id) return false;
  const actual = labels(value.labels);
  if (!actual || actual.length !== selected.length) return false;
  const names = new Map(actual.map((label) => [label.id, label.name]));
  return selected.every((label) => names.get(label.id) === label.name);
}
