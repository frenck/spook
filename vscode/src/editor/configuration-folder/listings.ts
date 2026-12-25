import type { Entry, Listing } from "./protocol.ts";

export const parentOf = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const join = (folder: string, name: string) =>
  folder ? folder + "/" + name : name;
export const isBelow = (path: string, folder: string) =>
  !folder || path.startsWith(folder + "/");

const systemNames = new Set([".HA_VERSION", ".ha_run.lock"]);

// What Home Assistant keeps for itself, and nobody edits: its settings, its
// database, its version and its lock. What is closed for another reason, like
// a backup, is somebody's own.
export const isSystemFile = (path: string, { closed }: Entry) =>
  closed === "settings" || closed === "database" || systemNames.has(path);

export type Known = {
  marker: string;
  entries: Map<string, Entry>;
  // More than the home lists.
  cut: boolean;
  at: number;
};

export type Difference = {
  path: string;
  type: "created" | "changed" | "deleted";
};

// More than one request can ask about. The one nobody looked at for the
// longest time makes room.
const most = 200;

// A link to a folder is not that folder.
const kindOf = ({ folder, link }: Entry) =>
  (link ? "link to " : "") + (folder ? "folder" : "file");

// What the home said is in its folders. Only the folders somebody or
// something looked in, never the whole tree.
export function folderListings() {
  const known = new Map<string, Known>();
  // What somebody got to see under each name, or "changed" when that was more
  // than one kind of thing, and which version of it. Nothing in here makes room
  // for something else: not knowing what somebody saw is no yes to deleting it.
  const seen = new Map<string, { kind: string; marker?: string }>();

  function forget(folder: string) {
    known.delete(folder);
    for (const path of known.keys())
      if (isBelow(path, folder)) known.delete(path);
  }

  function makeRoom() {
    for (const path of known.keys()) {
      if (known.size <= most) return;
      // Without the root there is nothing to look at.
      if (path) known.delete(path);
    }
  }

  function* differences(folder: string, before: Known, now: Known) {
    for (const [name, entry] of before.entries) {
      const path = join(folder, name);
      const next = now.entries.get(name);
      if (!next || kindOf(entry) !== kindOf(next)) {
        forget(path);
        yield { path, type: "deleted" } as const;
      }
    }
    for (const [name, entry] of now.entries) {
      const path = join(folder, name);
      const previous = before.entries.get(name);
      if (!previous || kindOf(previous) !== kindOf(entry))
        yield { path, type: "created" } as const;
      else if (
        previous.marker !== entry.marker ||
        previous.closed !== entry.closed
      )
        yield { path, type: "changed" } as const;
    }
  }

  return {
    get(folder: string) {
      const found = known.get(folder);
      if (!found) return;
      // Looked at last, so the last to go.
      known.delete(folder);
      known.set(folder, found);
      return found;
    },

    // Everything to ask about again, with what it was.
    all: () => [...known].map(([path, { marker }]) => ({ path, marker })),

    has: (folder: string) => known.has(folder),

    // Keeps what the home says, and tells what is different from before.
    take(listing: Extract<Listing, { marker: string }>): Difference[] {
      const { path, marker, entries, cut } = listing;
      const before = known.get(path);
      if (!entries) {
        if (before) before.at = Date.now();
        return [];
      }

      const now: Known = {
        marker,
        entries: new Map(entries.map((entry) => [entry.name, entry])),
        cut: !!cut,
        at: Date.now(),
      };
      known.set(path, now);
      const changes = before ? [...differences(path, before, now)] : [];
      makeRoom();
      return changes;
    },

    // What this window did itself does not have to come from the home first.
    // Without a marker, the next look gets the whole listing again.
    put(path: string, entry: Entry | undefined) {
      const folder = known.get(parentOf(path));
      if (entry) seen.set(path, { kind: kindOf(entry), marker: entry.marker });
      else forget(path);
      if (!folder) return;
      folder.marker = "";
      if (entry) folder.entries.set(nameOf(path), entry);
      else folder.entries.delete(nameOf(path));
    },

    // The Explorer gets to show these. A question about what was there before
    // can still be on the screen.
    show(folder: string, entries: Entry[]) {
      for (const entry of entries) {
        const path = join(folder, entry.name);
        const kind = kindOf(entry);
        const before = seen.get(path)?.kind ?? kind;
        seen.set(path, {
          kind: before === kind ? kind : "changed",
          marker: entry.marker,
        });
      }
    },

    // Whether this is what somebody saw there. After a no they are told, so the
    // next time it is. Then any version will do: a log would never be the same.
    saw(path: string, entry: Entry): "this" | "something else" | "nothing" {
      const before = seen.get(path);
      const kind = kindOf(entry);
      seen.set(path, { kind });
      if (!before) return "nothing";
      const same =
        before.kind === kind &&
        (!before.marker || before.marker === entry.marker);
      return same ? "this" : "something else";
    },

    forget,
    clear() {
      known.clear();
      seen.clear();
    },
  };
}
