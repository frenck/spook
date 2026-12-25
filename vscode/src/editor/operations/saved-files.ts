import {
  changedParts,
  type Part,
  type Parts,
  type Way,
} from "./saved-parts.ts";

type SavedFile = {
  // What Home Assistant read, as far as Spook can tell from here: the file
  // before the first save that it was not told about. Not there when Spook did
  // not see that version, or when it had an error.
  read: Parts | undefined;
  saved: Parts;
  broken: boolean;
};

// Without the version from before, there is no telling what is left after a
// reload of a part. A person who chose one from the list knows what it was for.
function readAll(saved: Parts, covers: (way: Way) => boolean) {
  return (
    covers("unknown") || [...saved.values()].every(({ way }) => covers(way))
  );
}

// The saved files that Home Assistant did not read yet. Going back to what it
// did read is not something to tell it about.
export function savedFiles() {
  const files = new Map<string, SavedFile>();
  // What the reloads that are running started with.
  const running = new Set<Map<string, Parts>>();

  const waits = ({ read, saved, broken }: SavedFile) =>
    broken || changedParts(read, saved).size > 0;

  // The person can go back to what was read while a reload takes the version in
  // between. So a file stays until the reload is done with it.
  function forgetRead() {
    for (const [key, file] of files)
      if (!waits(file) && ![...running].some((start) => start.has(key)))
        files.delete(key);
  }

  return {
    // Without parts, the file has an error, and nothing in it can be read.
    save(key: string, before: Parts | undefined, after: Parts | undefined) {
      const known = files.get(key);
      const read = known ? known.read : before;
      files.set(key, {
        read,
        saved: after ?? known?.saved ?? read ?? new Map<string, Part>(),
        broken: !after,
      });
      forgetRead();
    },

    // A reload reads the files as they are when it starts. Edits that the
    // person saves while it runs may be too late for it. An error in one of
    // them stops Home Assistant from reading the rest.
    reading(covers: (way: Way) => boolean) {
      if ([...files.values()].some(({ broken }) => broken)) return () => {};
      const start = new Map(
        Array.from(files, ([key, { saved }]) => [key, saved]),
      );
      running.add(start);
      return (done = true) => {
        // The person dismissed all of it, or left this home.
        if (!running.delete(start)) return;
        if (!done) return forgetRead();
        for (const [key, saved] of start) {
          const file = files.get(key);
          if (!file) continue;
          if (!file.read && !readAll(saved, covers)) continue;
          const read = new Map(file.read);
          for (const [part, { way }] of read)
            if (covers(way) && !saved.has(part)) read.delete(part);
          for (const [part, content] of saved)
            if (!file.read || covers(content.way)) read.set(part, content);
          file.read = read;
        }
        forgetRead();
      };
    },

    ways() {
      const ways = new Set<Way>();
      for (const { read, saved, broken } of files.values())
        if (!broken) for (const way of changedParts(read, saved)) ways.add(way);
      return ways;
    },

    keys: () =>
      [...files].filter(([, file]) => waits(file)).map(([key]) => key),
    broken: () => [...files].find(([, { broken }]) => broken)?.[0],
    clear() {
      files.clear();
      running.clear();
    },
  };
}

export type Need =
  | { kind: "reload"; services: string[] }
  // Spook does not know which of the two, so the person has to choose.
  | { kind: "either" }
  | { kind: "restart" };

// What it takes to have everything read. A restart reads it all, so nothing
// else matters next to it. The home has no reload for what only starts with it.
export function needed(
  ways: ReadonlySet<Way>,
  offered: ReadonlySet<string> | undefined,
): Need | undefined {
  if (!ways.size) return;
  if (ways.has("restart")) return { kind: "restart" };
  if (!offered) return { kind: "either" };

  const services = [...ways].filter((way) => way !== "unknown");
  if (services.some((service) => !offered.has(service)))
    return { kind: "restart" };
  return ways.has("unknown")
    ? { kind: "either" }
    : { kind: "reload", services };
}
