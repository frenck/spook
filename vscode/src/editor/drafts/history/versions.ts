import type { DocumentRef } from "../draft.ts";
import type { Change } from "./changes.ts";

export type HistoryItem = { home: string; ref: DocumentRef; key: string };

// Where a version comes from:
// - saved: somebody saved it here;
// - before: Home Assistant had it before the first save here;
// - outside: Home Assistant had it before a later save, and it did not come
//   from the versions kept here;
// - deleted: it was deleted here.
type Origin = "saved" | "before" | "outside" | "deleted";

export type Version = {
  at: number;
  text: string;
  revision: string;
  origin: Origin;
  name?: string;
  // Only there when both sides of the change were known.
  changes?: Change[];
};

export type Kept = {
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
  list(item: HistoryItem, limit?: number): Promise<Kept>;
  // Every item of a home that has versions, with its newest one.
  items(home: string): Promise<{ item: HistoryItem; newest: Version }[]>;
  drop(item: HistoryItem): Promise<void>;
  forget(home: string): Promise<void>;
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

// Two windows can save the same item right after each other. The second then
// finds a version that the first had not written yet, and keeps it as well.
export function withoutRepeats(versions: Version[]) {
  const found = ({ origin }: Version) =>
    origin === "before" || origin === "outside";
  const kept: Version[] = [];

  versions.forEach((version, index) => {
    const older = versions[index + 1];
    if (found(version) && older?.revision === version.revision) return;
    if (kept.at(-1)?.text === version.text) return;
    kept.push(version);
  });
  return kept;
}
