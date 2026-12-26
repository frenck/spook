import { countText, listText, momentText, t } from "../../i18n.ts";
import { changesText } from "../drafts/history/changes.ts";
import type { Inventory } from "../targets/target-health.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import {
  type Door,
  doorOf,
  keyOf,
  type Reach,
  reach,
  starts,
} from "./reach.ts";
import { type Use, type Uses, usesOf } from "./uses.ts";
import { changesOf, type Version } from "./version.ts";

// What is known of the home. Without an inventory, why there is none.
export type KnownHome =
  | { inventory: Inventory; since?: number }
  | { inventory?: undefined; why: "disconnected" | "unreadable" };

export type SummaryText = {
  lines: string[];
  // Something in it is only right as long as the home stays away.
  waits?: boolean;
};

// More than a few names is a list to read, not a summary.
const shownNames = 3;
const longestName = 80;

const doorNames: Record<Door, () => string> = {
  lock: () => t("lock"),
  alarm: () => t("alarm"),
  valve: () => t("valve"),
  door: () => t("door"),
  garage: () => t("garage door"),
  gate: () => t("gate"),
  cover: () => t("cover"),
};

const kindNames: Record<Exclude<TargetKind, "entity">, () => string> = {
  device: () => t("device"),
  area: () => t("area"),
  floor: () => t("floor"),
  label: () => t("label"),
};

// A name is what a person wrote. It stays on its line, in its direction.
function oneLine(name: string) {
  const letters = [
    ...name
      .replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/gu, " ")
      .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
      .trim(),
  ];
  return letters.length > longestName
    ? letters.slice(0, longestName).join("") + "…"
    : letters.join("");
}

function nameOf({ kind, id }: Pick<Use, "kind" | "id">, home?: Inventory) {
  const name =
    home?.registry.lookup(kind, id)?.name ??
    (kind === "entity" ? home?.states.get(id)?.name : undefined);
  return (name && oneLine(name)) || id;
}

// The first few by name, and how many there are after that.
function shortList(names: string[]) {
  const more = names.length - shownNames;
  return more > 0
    ? [...names.slice(0, shownNames), t("{0} more", more)]
    : names;
}

// Without a home there are only the IDs, and what those say of themselves.
function withoutHome({ targets }: Uses): Reach {
  const uses = targets.filter(({ guessed, created }) => !guessed && !created);
  const entities = uses.filter(({ kind }) => kind === "entity");
  return {
    entities: new Map(entities.map(({ id }) => [id, undefined])),
    named: new Map(uses.map((use) => [keyOf(use), use])),
    missing: new Map(),
    unknown: new Set(
      entities.filter(({ id, by }) => starts(id, by)).map(({ id }) => id),
    ),
  };
}

function newNames(before: Reach, after: Reach, home?: Inventory) {
  const isNew = ({ kind, id }: Use) =>
    kind === "entity"
      ? !before.entities.has(id)
      : !before.named.has(keyOf({ kind, id }));

  const doors: string[] = [];
  const told = new Set<string>();
  for (const [id, through] of after.entities) {
    const door = doorOf(id, home?.states.get(id));
    if (!door || before.entities.has(id)) continue;
    told.add(id);
    const name = nameOf({ kind: "entity", id }, home);
    const what = doorNames[door]();
    doors.push(
      through
        ? t("{0} ({1}, through {2})", name, what, nameOf(through, home))
        : `${name} (${what})`,
    );
  }

  const others = [...after.named.values()]
    .filter((use) => isNew(use) && !told.has(use.id))
    .map((use) =>
      use.kind === "entity"
        ? nameOf(use, home)
        : `${nameOf(use, home)} (${kindNames[use.kind]()})`,
    );
  // These are never cut off, however many there are.
  return [...doors, ...shortList(others)];
}

function added(before: string[], after: string[]) {
  const known = new Set(before);
  return after.filter((one) => !known.has(one)).length;
}

function missingNames(before: Reach, after: Reach) {
  const isNew = [...after.missing.values()].filter(
    (use) => !before.missing.has(keyOf(use)),
  );
  const isDoor = ({ kind, id }: Use) => kind === "entity" && !!doorOf(id);
  return [
    ...isNew.filter(isDoor).map(({ id }) => id),
    ...shortList(isNew.filter((use) => !isDoor(use)).map(({ id }) => id)),
  ];
}

function notChecked(
  before: { uses: Uses; reached: Reach },
  after: { uses: Uses; reached: Reach },
  home: Inventory | undefined,
) {
  const parts: string[] = [];
  const open = added(before.uses.open, after.uses.open);
  if (open)
    parts.push(
      countText(
        open,
        "{0} template that can reach anything",
        "{0} templates that can reach anything",
      ),
    );

  const started = [...after.reached.unknown]
    .filter((id) => !before.reached.unknown.has(id))
    .map((id) => nameOf({ kind: "entity", id }, home));
  if (started.length)
    parts.push(t("what {0} does", listText(shortList(started))));

  if (added(before.uses.blueprints, after.uses.blueprints))
    parts.push(t("what the blueprint does"));

  const cards = added(before.uses.customCards, after.uses.customCards);
  if (cards)
    parts.push(countText(cards, "{0} custom card", "{0} custom cards"));

  const missing = missingNames(before.reached, after.reached);
  if (missing.length)
    parts.push(t("{0}, not found in this home", listText(missing)));
  return parts;
}

// Whether what is new can only be told by asking the home. What an area or a
// group stands for also depends on what is done to it.
export function needsHome(before: Version, after: Version) {
  const how = (use: Use) =>
    use.kind === "entity" && !/^(?:group|scene)\./.test(use.id)
      ? keyOf(use)
      : [keyOf(use), use.by, ...(use.excluded ?? []).map(keyOf)].join(" ");
  const known = new Set(usesOf(before).targets.map(how));
  return usesOf(after).targets.some((use) => !known.has(how(use)));
}

export function summaryOf(
  before: Version,
  after: Version,
  home?: KnownHome,
): SummaryText {
  const old = usesOf(before);
  const now = usesOf(after);
  const inventory = home?.inventory;
  const reached = (uses: Uses) =>
    inventory ? reach(uses.targets, inventory) : withoutHome(uses);
  const [was, is] = [reached(old), reached(now)];

  const lines = [changesText(changesOf(before, after))];
  const names = newNames(was, is, inventory);
  if (names.length) lines.push(t("New: {0}", names.join(", ")));

  const unchecked = notChecked(
    { uses: old, reached: was },
    { uses: now, reached: is },
    inventory,
  );
  if (home && !home.inventory)
    unchecked.push(
      home.why === "disconnected"
        ? t("what is in your home, because there is no connection")
        : t("what is in your home, because Spook could not read it"),
    );
  else if (home?.since !== undefined)
    unchecked.push(
      t("what changed in your home since {0}", momentText(home.since)),
    );
  if (unchecked.length)
    lines.push(t("Not checked: {0}", unchecked.join(" · ")));

  return {
    lines,
    waits: !!home && !(home.inventory && home.since === undefined),
  };
}
