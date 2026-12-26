import { mapping } from "../../../protocol/values.ts";
import {
  alike,
  canonical,
  mostAlike,
  mostSame,
  pairs,
  refuseTooMany,
  same,
} from "./compare.ts";
import type { Part } from "./part-reader.ts";
import { Refusal } from "./refusal.ts";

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
type Behind = (part: Part) => {
  // What the YAML says, with everything that was left out.
  meaning: string;
  // Only what was left out of its own options.
  left: string;
  comments: string[];
};

// The ones to do without, when that is all that happened to a list. Of two
// that are the same, the one with a comment is worth more.
function surplus(old: Part[], values: unknown[], behind: Behind) {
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
// Which parts of a list are as they were, by where they are in the new one. The
// new list may use the places in free.
function unchanged(
  items: Part[],
  wanted: Part[],
  value: unknown[],
  free: number[],
) {
  const stays = new Map<number, Part>();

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
  return stays;
}

type Run = { old: Part[]; new: number[] };

// What went and what came between every two that stayed.
function runsBetween(
  stays: ReadonlyMap<number, Part>,
  old: Part[],
  value: unknown[],
  free: number[],
) {
  // One that is the same as before, somewhere else, moved.
  const moved = new Set(
    free
      .filter((index) => !stays.has(index))
      .map((index) => canonical(value[index])),
  );
  const kept = new Set(stays.values());
  const were = new Set(
    old.filter((item) => !kept.has(item)).map((item) => canonical(item.value)),
  );

  let run: Run = { old: [], new: [] };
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
  return runs.map((each) => ({
    ...each,
    old: each.old.filter((item) => !moved.has(canonical(item.value))),
  }));
}

// Between two that stayed, one can be the changed version of another.
function changedVersions(run: Run, value: unknown[]) {
  if (run.old.length === 1 && run.new.length === 1)
    return new Map([[run.new[0], run.old[0]]]);
  return pairs(run.old, run.new, mostAlike, (one, index) => {
    const score = alike(one.value, value[index]);
    return score < 0.3 ? 0 : score;
  });
}

// Finds out what went where, for one change of a dashboard.
class Planner {
  private readonly behind: Behind;
  // What went away, and what came, in the whole dashboard. A card that went
  // from one section to another is in both.
  private readonly gone = new Set<Part>();
  private fresh: { entries: Entry[]; index: number; value: unknown }[] = [];
  private anyNew = false;
  // The ones that something else was taken for, or could have been.
  private readonly guesses = new Set<Part>();
  // The lists that something left.
  private readonly thinned: { items: Part[]; removed: Part[] }[] = [];

  constructor(behind: Behind) {
    this.behind = behind;
  }

  change(root: Part, next: unknown) {
    const plan = this.plan(root, next);

    // Now everything is known, find out where the new ones came from. One that
    // moved and changed can hold a move of its own.
    while (this.fresh.length) {
      const fresh = this.fresh;
      this.fresh = [];
      this.findMoves(fresh);
    }
    this.refuseGuesses();
    return {
      plan,
      gone: [...this.gone],
      anyNew: this.anyNew,
      guesses: [...this.guesses],
    };
  }

  private plan(part: Part, value: unknown): Plan {
    if (same(part.value, value)) return { kind: "same" };
    if (part.fixed) return { kind: "replace", value };
    if (part.fields && mapping(value) && mapping(part.value))
      return this.planMap(part.fields, part.value, value);
    if (part.items && Array.isArray(value))
      return this.planList(part.items, value);
    return { kind: "replace", value };
  }

  private planMap(
    fields: ReadonlyMap<string, Part>,
    before: Record<string, unknown>,
    value: Record<string, unknown>,
  ): Plan {
    const changed: { part: Part; key: string; plan: Plan }[] = [];
    const added: { key: string; value: unknown; after?: string }[] = [];
    let after: string | undefined;
    for (const [key, child] of Object.entries(value)) {
      if (child === undefined) continue;
      const field = fields.get(key);
      if (!Object.hasOwn(before, key) || !field) {
        if (!Object.hasOwn(before, key) || !same(before[key], child))
          added.push({ key, value: child, after });
      } else {
        const plan = this.plan(field, child);
        if (plan.kind !== "same") changed.push({ part: field, key, plan });
      }
      after = key;
    }
    const removed = Object.keys(before).filter(
      (key) => value[key] === undefined,
    );
    return { kind: "map", changed, removed, added };
  }

  private planList(items: Part[], value: unknown[]): Plan {
    // What Spook made up only stays at the front, where it is made up again.
    const madeUp = items[0] && !items[0].node ? items[0] : undefined;
    const old = madeUp ? items.slice(1) : items;
    const staysMadeUp = !!madeUp && same(madeUp.value, value[0]);
    const free = value.map((_, index) => index).slice(staysMadeUp ? 1 : 0);

    const without = surplus(
      old,
      free.map((index) => value[index]),
      this.behind,
    );
    const wanted = old.filter((item) => !without.has(item));
    const stays = unchanged(items, wanted, value, free);
    if (staysMadeUp) stays.set(0, madeUp);
    for (const run of runsBetween(stays, old, value, free))
      for (const [index, item] of changedVersions(run, value))
        stays.set(index, item);

    const entries = value.map((item, index): Entry => {
      const part = stays.get(index);
      return part
        ? { kind: "stays", part, plan: this.plan(part, item) }
        : { kind: "new", value: item };
    });
    for (const [index, entry] of entries.entries())
      if (entry.kind === "new")
        this.fresh.push({ entries, index, value: entry.value });

    const staying = new Set(stays.values());
    const removed = items.filter((item) => !staying.has(item));
    for (const item of removed) this.gone.add(item);
    if (removed.length) this.thinned.push({ items, removed });
    return { kind: "list", entries, removed };
  }

  private findMoves(
    fresh: { entries: Entry[]; index: number; value: unknown }[],
  ) {
    const changed = fresh.filter(({ entries, index, value }) => {
      const found = [...this.gone].filter(
        (item) => item.node && same(item.value, value),
      );
      if (!found.length) return true;
      if (found.some((item) => !this.isTwin(found[0], item)))
        throw new Refusal("alike");
      const notes = (part: Part) => this.behind(part).comments.length;
      const [part] = found.sort((one, other) => notes(other) - notes(one));
      this.gone.delete(part);
      entries[index] = { kind: "moves", part, plan: { kind: "same" }, value };
      return false;
    });

    refuseTooMany(changed.length, this.gone.size, mostAlike);
    for (const { entries, index, value } of changed) {
      const [closest] = [...this.gone]
        .filter((item) => item.node && item.whole && !item.fixed)
        .map((part) => ({ part, score: alike(part.value, value) }))
        .filter(({ score }) => score >= 0.6)
        .sort((one, other) => other.score - one.score);
      if (!closest) {
        this.anyNew = true;
        continue;
      }
      const { part } = closest;
      this.gone.delete(part);
      entries[index] = {
        kind: "moves",
        part,
        plan: this.plan(part, value),
        value,
      };
    }
  }

  // Whether the YAML of two that look the same says the same.
  private isTwin(one: Part, other: Part) {
    return this.behind(one).meaning === this.behind(other).meaning;
  }

  private isLookalike(one: Part, other: Part) {
    return (
      this.behind(one).left !== this.behind(other).left &&
      ownOf(one) === ownOf(other)
    );
  }

  // Which one went is a guess when another one looks the same. That is fine
  // as long as it makes no difference.
  private refuseGuesses() {
    for (const { items, removed } of this.thinned) {
      if (removed.some((part) => !this.gone.has(part)))
        this.refuseMixUps(items);
      for (const part of removed) if (part.node) this.refuseGuess(part, items);
    }
  }

  private refuseGuess(part: Part, items: Part[]) {
    const others = items.filter((item) => item !== part && item.node);
    if (others.some((other) => this.isLookalike(part, other)))
      throw new Refusal("alike");
    const twins = others.filter(
      (item) => !this.gone.has(item) && same(item.value, part.value),
    );
    if (twins.some((twin) => !this.isTwin(part, twin)))
      throw new Refusal("alike");
    for (const twin of twins) this.guesses.add(twin);
    if (!twins.length || !this.gone.has(part)) return;

    const kept = twins.map((twin) => this.behind(twin).comments);
    for (const note of this.behind(part).comments)
      if (!kept.some((notes) => notes.includes(note)))
        throw new Refusal("alike");
  }

  // Moving one of two up is the same as moving what is between them down.
  private refuseMixUps(items: Part[]) {
    const looks = new Map<string, Part[]>();
    for (const item of items) {
      if (!item.node) continue;
      const own = ownOf(item);
      looks.set(own, [...(looks.get(own) ?? []), item]);
    }
    for (const group of looks.values()) {
      if (group.length < 2) continue;
      for (const item of group) {
        if (this.isLookalike(group[0], item)) throw new Refusal("alike");
        const twin = group.find((other) => same(other.value, item.value));
        if (twin && !this.isTwin(twin, item)) throw new Refusal("alike");
        this.guesses.add(item);
      }
    }
  }
}

// Returns what really went away as well, and did not come back elsewhere, and
// whether there is anything new. That can be the changed version of what went.
export function planChange(root: Part, next: unknown, behind: Behind) {
  return new Planner(behind).change(root, next);
}
