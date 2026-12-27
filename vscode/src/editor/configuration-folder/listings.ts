import { join } from "../configuration/paths.ts";
import type { Entry, FolderListing } from "./protocol.ts";

export const parentOf = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const isBelow = (path: string, folder: string) =>
  !folder || path.startsWith(folder + "/");

const systemNames = new Set([".HA_VERSION", ".ha_run.lock"]);

// What Home Assistant keeps for itself, and no person edits: its settings, its
// database, its version and its lock. What is closed for another reason, like
// a backup, belongs to the person.
export const isSystemFile = (path: string, { closed }: Entry) =>
  closed === "settings" || closed === "database" || systemNames.has(path);

export type KnownFolder = {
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

// More than one request can ask about. The one that was not looked at for the
// longest time makes room.
const most = 200;

// A link to a folder is not that folder.
const kindOf = ({ folder, link }: Entry) =>
  (link ? "link to " : "") + (folder ? "folder" : "file");

type SeenThing = {
  kind: string;
  marker?: string;
  // The person was told that this file changed. A log would never be the same,
  // so the next delete takes any version of it.
  anyVersion?: boolean;
};
const isSame = ({ kind, marker, anyVersion }: SeenThing, entry: Entry) =>
  kind === kindOf(entry) &&
  // Without a marker there is no telling.
  (anyVersion || (!!marker && marker === entry.marker));

// What the home said is in its folders. Only the folders that the person or VS
// Code looked in, never the whole tree.
export function folderListings() {
  const known = new Map<string, KnownFolder>();
  // What the Explorer showed under each name, or "changed" when that was more
  // than one thing or version. Nothing in here makes room for something else:
  // not knowing what it showed is no yes to deleting it.
  const seen = new Map<string, SeenThing>();

  function told(path: string, entry: Entry) {
    const { folder, marker } = entry;
    seen.set(path, { kind: kindOf(entry), marker, anyVersion: !folder });
  }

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

  function* differences(folder: string, before: KnownFolder, now: KnownFolder) {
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
      // Of a folder, what is in it tells its own changes.
      else if (
        (!entry.folder && previous.marker !== entry.marker) ||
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

    hasRoot: () => known.has(""),

    // Keeps what the home says, and tells what is different from before.
    take({ path, marker, entries, cut }: FolderListing): Difference[] {
      const before = known.get(path);
      if (!entries) {
        if (before) before.at = Date.now();
        return [];
      }

      const now: KnownFolder = {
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
      else {
        forget(path);
        // What comes here next is new to the person.
        for (const old of seen.keys())
          if (old === path || isBelow(old, path)) seen.delete(old);
      }
      if (!folder) return;
      folder.marker = "";
      if (entry) folder.entries.set(nameOf(path), entry);
      else folder.entries.delete(nameOf(path));
    },

    // The Explorer gets to show these. A question about what was there before
    // can still be on the screen, so a change stays one until the person is told.
    show(folder: string, entries: Entry[]) {
      for (const entry of entries) {
        const path = join(folder, entry.name);
        const before = seen.get(path);
        if (!before)
          seen.set(path, { kind: kindOf(entry), marker: entry.marker });
        else if (!isSame(before, entry)) seen.set(path, { kind: "changed" });
      }
    },

    // Whether this is what the person saw there. After a no they are told, so
    // the next time it is.
    saw(path: string, entry: Entry): "this" | "something else" | "nothing" {
      const before = seen.get(path);
      if (before && isSame(before, entry)) {
        // One time any version is no yes to the ones after it.
        seen.set(path, { kind: before.kind, marker: entry.marker });
        return "this";
      }
      told(path, entry);
      return before ? "something else" : "nothing";
    },

    // The home told the person that this changed.
    told,

    forget,
    clear() {
      known.clear();
      seen.clear();
    },
  };
}
