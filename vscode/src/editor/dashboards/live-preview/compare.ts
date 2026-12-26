import { mapping } from "../../../protocol/values.ts";
import { Refusal } from "./refusal.ts";

const known = new WeakMap<object, string>();

// The same text for the same value, in whatever order its keys are.
export function canonical(value: unknown): string {
  if (!value || typeof value !== "object")
    return JSON.stringify(value) ?? "null";
  let text = known.get(value);
  if (text !== undefined) return text;
  text = Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : `{${Object.entries(value)
        .filter(([, child]) => child !== undefined)
        .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
        .sort()
        .join(",")}}`;
  known.set(value, text);
  return text;
}

export const same = (one: unknown, other: unknown) =>
  one === other || canonical(one) === canonical(other);

// Every option in here, to tell how much two cards share. The ones of cards in
// it are only counted when asked to look deeper.
function options(
  value: unknown,
  deep: boolean,
  name = "",
  found: string[] = [],
) {
  if (Array.isArray(value)) {
    if (deep) for (const item of value) options(item, deep, name, found);
  } else if (mapping(value)) {
    if (deep || !name)
      for (const [key, child] of Object.entries(value))
        options(child, deep, key, found);
  } else found.push(`${name}:${canonical(value)}`);
  return found;
}

function shared(one: unknown, other: unknown, deep: boolean) {
  const [mine, theirs] = [options(one, deep), options(other, deep)];
  const left = new Map<string, number>();
  for (const option of mine) left.set(option, (left.get(option) ?? 0) + 1);
  let count = 0;
  for (const option of theirs) {
    const more = left.get(option) ?? 0;
    if (more) count++;
    left.set(option, more - 1);
  }
  const all = mine.length + theirs.length;
  return all ? (2 * count) / all : 1;
}

// From 0, nothing in common, to 1, the same options. A section without its
// cards is still that section, so its own options count as much as all of them.
export function alike(one: unknown, other: unknown) {
  if (!mapping(one) || !mapping(other)) return 0;
  const score = (shared(one, other, false) + shared(one, other, true)) / 2;
  return one.type === other.type ? score : score / 2;
}

// Comparing every card with every other one takes long after pasting a few
// hundred of them. VS Code stands still in the meantime, so there is an end to
// it. Whether two are the same is quicker to tell than how much alike.
export const mostSame = 4_000_000;
export const mostAlike = 250_000;

export function refuseTooMany(ones: number, others: number, most: number) {
  if (ones * others > most) throw new Refusal("too_much");
}

// The best way to pair two rows without crossing pairs.
export function pairs<One, Other>(
  ones: One[],
  others: Other[],
  most: number,
  score: (one: One, other: Other) => number,
) {
  refuseTooMany(ones.length, others.length, most);
  const best = Array.from({ length: ones.length + 1 }, () =>
    new Array<number>(others.length + 1).fill(0),
  );
  const scores = ones.map((one) => others.map((other) => score(one, other)));
  for (let i = ones.length - 1; i >= 0; i--)
    for (let j = others.length - 1; j >= 0; j--)
      best[i][j] = Math.max(
        best[i + 1][j],
        best[i][j + 1],
        scores[i][j] ? scores[i][j] + best[i + 1][j + 1] : 0,
      );

  const result = new Map<Other, One>();
  let [i, j] = [0, 0];
  while (i < ones.length && j < others.length) {
    if (scores[i][j] && best[i][j] === scores[i][j] + best[i + 1][j + 1])
      result.set(others[j++], ones[i++]);
    else if (best[i][j] === best[i + 1][j]) i++;
    else j++;
  }
  return result;
}
