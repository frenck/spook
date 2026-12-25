import type { DocumentRef } from "../draft.ts";
import type { Writer } from "../written.ts";
import type { Change } from "./changes.ts";

export type HistoryItem = { home: string; ref: DocumentRef; key: string };

// Where a version comes from:
// - saved: the person saved it here;
// - before: Home Assistant had it before the first change kept here;
// - outside: Home Assistant has it, or had it, and it was not saved here;
// - deleted: it was deleted here;
// - gone, replaced: the last version that was read before Home Assistant could
//   not open the item any more, or had another one in its place.
type Origin = "saved" | "before" | "outside" | "deleted" | "gone" | "replaced";

export type Version = {
  at: number;
  text: string;
  revision: string;
  origin: Origin;
  name?: string;
  // Only there when both sides of the change were known.
  changes?: Change[];
  // Who made a version from outside, when Home Assistant knows.
  by?: Writer;
  // The time is when Spook found it. It changed at some time before that.
  found?: true;
  // Something was there right before it that Spook did not read here.
  unseen?: true;
};

// After this version there was no such item any more, or none to edit.
export function ended({ origin }: Version) {
  return origin === "deleted" || origin === "gone" || origin === "replaced";
}

export type StoredVersions = {
  // Newest first.
  versions: Version[];
  unreadable: number;
};

export type VersionStore = {
  // Whether versions outlive the tab of their item.
  lasting: boolean;
  // Another account at the same address never gets to see what was kept before.
  signedIn(home: string, account: string): Promise<void>;
  // Says whether the versions are really there.
  add(item: HistoryItem, versions: Version[]): Promise<boolean>;
  list(item: HistoryItem, limit?: number): Promise<StoredVersions>;
  // Every item of a home that has versions, with its newest one.
  items(home: string): Promise<{ item: HistoryItem; newest: Version }[]>;
  drop(item: HistoryItem): Promise<void>;
  forget(home: string): Promise<void>;
  // Shows nothing of a home until its account signs in again. Only for versions
  // that last.
  hide?(home: string): Promise<void>;
  // For two homes that become one: how many versions do not fit any more, and
  // moving the ones of the first to the second. Only for versions that last.
  crowded?(from: string, into: string): Promise<number>;
  adopt?(from: string, into: string): Promise<void>;
  // Only for versions in memory, when this window lets go of its home.
  leave?(): Promise<void>;
  clear(): Promise<void>;
};

export type Limits = { versions: number; item: number; total: number };

export const versionLimit = 100;

const megabyte = 1024 * 1024;

// A version of a large dashboard takes some tens of kilobytes compressed, and
// most items take less than one. So this has room for a hundred versions of
// everything in a large home, and is still small for a computer. One item gets
// a quarter at most, so it can never push out all others.
export const diskLimits: Limits = {
  versions: versionLimit,
  item: 16 * megabyte,
  total: 64 * megabyte,
};

// In memory the text is not compressed, and a browser tab has less to spare.
export const memoryLimits: Limits = {
  versions: versionLimit,
  item: 8 * megabyte,
  total: 32 * megabyte,
};

type Measured = { item: string; at: number; size: number };

// What has to go, oldest first, over all items together.
export function overLimit<T extends Measured>(entries: T[], limits: Limits) {
  const items = new Map<string, { count: number; size: number }>();
  let total = 0;

  return [...entries]
    .sort((left, right) => right.at - left.at)
    .filter(({ item, size }) => {
      const used = items.get(item) ?? { count: 0, size: 0 };
      items.set(item, used);
      used.count++;
      used.size += size;
      if (used.count > limits.versions || used.size > limits.item) return true;

      total += size;
      return total > limits.total;
    });
}

// Windows on the same computer hear of the same change at the same moment, and
// can each keep it before they see what the other one wrote.
export const sameMoment = 10_000;

function noticed({ origin }: Version) {
  return origin !== "saved" && origin !== "deleted";
}

// Whether another line in the list tells the same as this one does.
function toldBetter(version: Version, versions: Version[], index: number) {
  return versions.some((other, place) => {
    if (
      other === version ||
      other.revision !== version.revision ||
      Math.abs(other.at - version.at) > sameMoment
    )
      return false;

    if (ended(version)) return other.origin === "deleted";
    if (ended(other)) return false;
    // Saving only comments does not make a version. Any other save did.
    if (other.origin === "saved")
      return place > index || other.changes?.length !== 0;
    return place < index;
  });
}

// Two windows can keep the same version right after each other. Then it shows
// once, and a save here says more than a change that was only noticed.
export function withoutRepeats(versions: Version[]) {
  const once = versions.filter(
    (version, index) =>
      !noticed(version) || !toldBetter(version, versions, index),
  );
  const kept: Version[] = [];

  once.forEach((version, index) => {
    const older = once[index + 1];
    if (
      noticed(version) &&
      !ended(version) &&
      older?.revision === version.revision &&
      !ended(older)
    )
      return;
    const newer = kept.at(-1);
    // Being gone is news, also when the same item is back since.
    if (newer?.text === version.text && (ended(newer) || !ended(version)))
      return;
    kept.push(version);
  });
  return kept;
}
