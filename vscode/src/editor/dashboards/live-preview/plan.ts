import { mapping } from "../../../protocol/values.ts";
import { Refusal } from "./refusal.ts";
import type { Part } from "./shown.ts";

// What has to happen to the YAML to get from the dashboard that was shown to
// the one that came back. Not how: that is for the text.
export type Plan =
  | { kind: "same" }
  | { kind: "replace"; value: unknown }
  | {
      kind: "map";
      changed: { part: Part; key: string; plan: Plan }[];
      removed: string[];
      added: { key: string; value: unknown; after?: string }[];
    }
  | { kind: "list"; entries: Entry[]; removed: Part[] };

export type Entry =
  // It stays where it is, changed or not.
  | { kind: "stays"; part: Part; plan: Plan }
  // It comes from another place, with its own text and comments.
  | { kind: "moves"; part: Part; plan: Plan; value: unknown }
  | { kind: "new"; value: unknown };

// What the page does not see of a part.
export type Behind = (part: Part) => {
  // What the YAML says, with everything that was left out.
  meaning: string;
  // Only what was left out of its own options.
  left: string;
  comments: string[];
};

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
function alike(one: unknown, other: unknown) {
  if (!mapping(one) || !mapping(other)) return 0;
  const score = (shared(one, other, false) + shared(one, other, true)) / 2;
  return one.type === other.type ? score : score / 2;
}

// Comparing every card with every other one takes long when somebody pastes a
// few hundred of them. VS Code stands still in the meantime, so there is an end
// to it. Whether two are the same is quicker to tell than how much alike.
const mostSame = 4_000_000;
const mostAlike = 250_000;

function refuseTooMany(ones: number, others: number, most: number) {
  if (ones * others > most) throw new Refusal("too_much");
}

// The best way to pair two rows without crossing pairs.
function pairs<One, Other>(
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

// Returns what really went away as well, and did not come back elsewhere, and
// whether there is anything new. That can be the changed version of what went.
export function planChange(root: Part, next: unknown, behind: Behind) {
  // What went away, and what came, in the whole dashboard. A card that went
  // from one section to another is in both.
  const gone = new Set<Part>();
  let fresh: { entries: Entry[]; index: number; value: unknown }[] = [];
  let anyNew = false;
  // The ones that something else was taken for, or could have been.
  const guesses = new Set<Part>();
  // The lists that something left.
  const thinned: { items: Part[]; removed: Part[] }[] = [];

  // Whether the YAML of two that look the same says the same.
  const isTwin = (one: Part, other: Part) =>
    behind(one).meaning === behind(other).meaning;

  // The ones to do without, when that is all that happened to a list. Of two
  // that are the same, the one with a comment is worth more.
  function surplus(old: Part[], values: unknown[]) {
    const wanted = new Map<string, number>();
    for (const value of values) {
      const name = canonical(value);
      wanted.set(name, (wanted.get(name) ?? 0) + 1);
    }
    const groups = new Map<string, Part[]>();
    for (const part of old) {
      const name = canonical(part.value);
      const group = groups.get(name);
      if (group) group.push(part);
      else groups.set(name, [part]);
    }
    const without = new Set<Part>();
    for (const [name, count] of wanted) {
      const group = groups.get(name) ?? [];
      if (group.length < count) return new Set<Part>();
      if (group.length === count) continue;
      const notes = (part: Part) => behind(part).comments.length;
      group.sort((one, other) => notes(other) - notes(one));
      for (const part of group.slice(count)) without.add(part);
    }
    return without;
  }

  // Without the cards in them. Two views with the same options look like they
  // changed places when only their cards did.
  const ownOf = ({ value }: Part) =>
    canonical(
      mapping(value)
        ? Object.fromEntries(
            Object.entries(value).filter(([, child]) => !Array.isArray(child)),
          )
        : value,
    );
  const isLookalike = (one: Part, other: Part) =>
    behind(one).left !== behind(other).left && ownOf(one) === ownOf(other);

  // Moving one of two up is the same as moving what is between them down.
  function refuseMixUps(items: Part[]) {
    const looks = new Map<string, Part[]>();
    for (const item of items) {
      if (!item.node) continue;
      const own = ownOf(item);
      looks.set(own, [...(looks.get(own) ?? []), item]);
    }
    for (const group of looks.values()) {
      if (group.length < 2) continue;
      const [first] = group;
      for (const item of group) {
        if (isLookalike(first, item)) throw new Refusal("alike");
        const twin = group.find((other) => same(other.value, item.value))!;
        if (!isTwin(twin, item)) throw new Refusal("alike");
        guesses.add(item);
      }
    }
  }

  // Which one went is a guess when another one looks the same. That is fine
  // as long as it makes no difference.
  function refuseGuesses() {
    for (const { items, removed } of thinned) {
      if (removed.some((part) => !gone.has(part))) refuseMixUps(items);
      for (const part of removed) {
        if (!part.node) continue;
        const others = items.filter((item) => item !== part && item.node);
        if (others.some((other) => isLookalike(part, other)))
          throw new Refusal("alike");
        const twins = others.filter(
          (item) => !gone.has(item) && same(item.value, part.value),
        );
        if (twins.some((twin) => !isTwin(part, twin)))
          throw new Refusal("alike");
        for (const twin of twins) guesses.add(twin);
        if (!twins.length || !gone.has(part)) continue;

        const kept = twins.map((twin) => behind(twin).comments);
        for (const note of behind(part).comments)
          if (!kept.some((notes) => notes.includes(note)))
            throw new Refusal("alike");
      }
    }
  }

  function plan(part: Part, value: unknown): Plan {
    if (same(part.value, value)) return { kind: "same" };
    if (part.fixed) return { kind: "replace", value };
    if (part.fields && mapping(value) && mapping(part.value))
      return planMap(part, part.value, value);
    if (part.items && Array.isArray(value)) return planList(part, value);
    return { kind: "replace", value };
  }

  function planMap(
    part: Part,
    before: Record<string, unknown>,
    value: Record<string, unknown>,
  ): Plan {
    const changed: { part: Part; key: string; plan: Plan }[] = [];
    const added: { key: string; value: unknown; after?: string }[] = [];
    let after: string | undefined;
    for (const [key, child] of Object.entries(value)) {
      if (child === undefined) continue;
      const field = part.fields!.get(key);
      if (!Object.hasOwn(before, key) || !field) {
        if (!Object.hasOwn(before, key) || !same(before[key], child))
          added.push({ key, value: child, after });
      } else {
        const inner = plan(field, child);
        if (inner.kind !== "same")
          changed.push({ part: field, key, plan: inner });
      }
      after = key;
    }
    const removed = Object.keys(before).filter(
      (key) => value[key] === undefined,
    );
    return { kind: "map", changed, removed, added };
  }

  function planList(part: Part, value: unknown[]): Plan {
    const items = part.items!;
    const entries: Entry[] = value.map((item) => ({
      kind: "new",
      value: item,
    }));
    const stays = new Map<number, Part>();

    // What Spook made up only stays at the front, where it is made up again.
    let first = 0;
    if (items[0] && !items[0].node && same(items[0].value, value[0])) {
      stays.set(0, items[0]);
      first = 1;
    }
    const old = items.slice(items[0]?.node ? 0 : 1);
    const free = value.map((_, index) => index).slice(first);

    const without = surplus(
      old,
      free.map((index) => value[index]),
    );
    const wanted = old.filter((item) => !without.has(item));

    // Most of a long list is as it was. What is the same at both ends stays,
    // without comparing it with anything else.
    let [from, to] = [0, wanted.length];
    while (from < to && same(wanted[from].value, value[free[from]])) from++;
    for (const [at, item] of wanted.slice(0, from).entries())
      stays.set(free[at], item);
    let end = free.length;
    while (
      to > from &&
      end > from &&
      same(wanted[to - 1].value, value[free[end - 1]])
    )
      stays.set(free[--end], wanted[--to]);

    // Of two that look the same, the one that is still in its place is it.
    const places = new Map(items.map((item, index) => [item, index]));
    const between = pairs(
      wanted.slice(from, to),
      free.slice(from, end),
      mostSame,
      (one, index) => {
        if (!same(one.value, value[index])) return 0;
        return places.get(one) === index ? 1 + 1e-6 : 1;
      },
    );
    for (const [index, item] of between) stays.set(index, item);

    // Between two that stayed, one can be the changed version of another. Not
    // when it is somewhere else as it was: that one moved.
    const moved = new Set(
      free
        .filter((index) => !stays.has(index))
        .map((index) => canonical(value[index])),
    );
    const kept = new Set(stays.values());
    const were = new Set(
      old
        .filter((item) => !kept.has(item))
        .map((item) => canonical(item.value)),
    );
    let run: { old: Part[]; new: number[] } = { old: [], new: [] };
    const runs = [run];
    let position = 0;
    for (const index of free) {
      const stayed = stays.get(index);
      if (!stayed) {
        if (!were.has(canonical(value[index]))) run.new.push(index);
        continue;
      }
      while (old[position] !== stayed) run.old.push(old[position++]);
      position++;
      runs.push((run = { old: [], new: [] }));
    }
    run.old.push(...old.slice(position));

    for (const each of runs) {
      const left = each.old.filter((item) => !moved.has(canonical(item.value)));
      const found =
        left.length === 1 && each.new.length === 1
          ? new Map([[each.new[0], left[0]]])
          : pairs(left, each.new, mostAlike, (one, index) => {
              const score = alike(one.value, value[index]);
              return score < 0.3 ? 0 : score;
            });
      for (const [index, item] of found) stays.set(index, item);
    }

    for (const [index, item] of stays)
      entries[index] = {
        kind: "stays",
        part: item,
        plan: plan(item, value[index]),
      };
    for (const [index, entry] of entries.entries())
      if (entry.kind === "new")
        fresh.push({ entries, index, value: entry.value });

    const staying = new Set(stays.values());
    const removed = items.filter((item) => !staying.has(item));
    for (const item of removed) gone.add(item);
    if (removed.length) thinned.push({ items, removed });
    return { kind: "list", entries, removed };
  }

  const result = plan(root, next);

  // Now everything is known, find out where the new ones came from. One that
  // moved and changed can hold a move of its own.
  while (fresh.length) {
    const now = fresh;
    fresh = [];
    const rest = now.filter(({ entries, index, value }) => {
      const found = [...gone].filter(
        (item) => item.node && same(item.value, value),
      );
      if (!found.length) return true;
      if (found.some((item) => !isTwin(found[0], item)))
        throw new Refusal("alike");
      const [part] = found.sort(
        (one, other) =>
          behind(other).comments.length - behind(one).comments.length,
      );
      gone.delete(part);
      entries[index] = {
        kind: "moves",
        part,
        plan: { kind: "same" },
        value,
      };
    });
    refuseTooMany(rest.length, gone.size, mostAlike);
    for (const { entries, index, value } of rest) {
      const [part] = [...gone]
        .filter((item) => item.node && item.whole && !item.fixed)
        .map((item) => ({ item, score: alike(item.value, value) }))
        .filter(({ score }) => score >= 0.6)
        .sort((one, other) => other.score - one.score);
      if (!part) {
        anyNew = true;
        continue;
      }
      gone.delete(part.item);
      entries[index] = {
        kind: "moves",
        part: part.item,
        plan: plan(part.item, value),
        value,
      };
    }
  }
  refuseGuesses();
  return { plan: result, gone: [...gone], anyNew, guesses: [...guesses] };
}
