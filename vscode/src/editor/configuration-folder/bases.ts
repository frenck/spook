import type { Memento, TextDocument } from "vscode";

import { editorBytes, savedAs } from "./editor-saves.ts";
import { isBelow } from "./listings.ts";
import { digest } from "./protocol.ts";

// VS Code does not tell an extension about the text of a larger file.
const compared = 50 * 1024 * 1024;
// An editor that shows an even older one can compare, and save from there.
const mostVersions = 20;

// Which version of a file the text in an editor started from. A save only goes
// through when the home still has that one.
//
// There is one rule: it is the version whose text the editor shows while it has
// no unsaved changes. Anything can read a file, and a read only says which
// versions there are.
export function editorBases(
  state: Memento,
  prefix: string,
  documentOf: (path: string) => TextDocument | undefined,
) {
  const bases = new Map<string, string>();
  // The hash of each version, by the hash of what an editor makes of its text.
  const versions = new Map<string, Map<string, string>>();
  // What an open editor last wrote, until VS Code says that save is done.
  const written = new Map<string, string>();

  // VS Code brings back unsaved typing after a window reload, without reading
  // the file again. Remember which version that typing started from, for as
  // long as there is any. A hash, never the text.
  const key = (path: string) => prefix + path;

  function remember(path: string) {
    const hash = bases.get(path);
    if (hash && state.get(key(path)) !== hash)
      void state.update(key(path), hash);
  }

  function forget(path: string) {
    if (state.get(key(path))) void state.update(key(path), undefined);
  }

  // Making a hash takes a moment. What happens to a file counts in the order it
  // happened.
  const busy = new Map<string, Promise<void>>();
  function inOrder(path: string, work: () => Promise<void> | void) {
    const next = (busy.get(path) ?? Promise.resolve()).then(work);
    busy.set(path, next);
    return next.finally(() => {
      if (busy.get(path) === next) busy.delete(path);
    });
  }

  async function add(path: string, hash: string, bytes: Uint8Array) {
    const known = versions.get(path) ?? new Map<string, string>();
    versions.set(path, known);
    // As it is, for an editor with another encoding than UTF-8.
    const names = [hash];
    if (bytes.length <= compared) names.push(await digest(editorBytes(bytes)));
    for (const name of names) {
      known.delete(name);
      known.set(name, hash);
    }
    for (const old of known.keys()) {
      if (known.size <= mostVersions) return;
      known.delete(old);
    }
  }

  // Looks at the text of an editor when it opens and each time it changes.
  function shown(path: string, doc: TextDocument) {
    const { isDirty } = doc;
    const text = isDirty ? undefined : savedAs(doc);
    return inOrder(path, async () => {
      const version = versions.get(path)?.get((await text) ?? "");
      if (version) {
        bases.set(path, version);
        return forget(path);
      }
      // Typing, or typing that VS Code just brought back. That can show up
      // before VS Code calls it unsaved.
      const before = state.get<string>(key(path));
      if (!bases.has(path) && before) bases.set(path, before);
      if (isDirty) remember(path);
    });
  }

  return {
    shown,

    async get(path: string) {
      await busy.get(path);
      return bases.get(path);
    },

    // Every read of the file passes here, for the editor or for anything else.
    // VS Code gets the text after this, so an editor never shows a version that
    // is not known yet.
    async read(path: string, hash: string, bytes: Uint8Array) {
      await inOrder(path, () => add(path, hash, bytes));
      const doc = documentOf(path);
      if (doc) await shown(path, doc);
    },

    // A save of the editor. What anything else wrote is for `read`: the editor
    // does not show that yet.
    wrote: (path: string, hash: string, bytes: Uint8Array) =>
      inOrder(path, async () => {
        await add(path, hash, bytes);
        bases.set(path, hash);
        written.set(path, hash);
        if (documentOf(path)?.isDirty) remember(path);
      }),

    // An undo while a save is still running can bring back the text of an
    // earlier save. VS Code then calls the file saved, but the home has the
    // undone text. Says so, and the editor reads the file again.
    async savedOtherText(path: string, doc: TextDocument) {
      const hash = written.get(path);
      written.delete(path);
      if (!hash || doc.isDirty) return false;
      const text = await savedAs(doc);
      return versions.get(path)?.get(text ?? "") !== hash;
    },

    closed: (path: string) =>
      inOrder(path, () => {
        // Something else can have opened it again.
        if (documentOf(path)) return;
        bases.delete(path);
        written.delete(path);
        forget(path);
      }),

    // A file or a folder that is somewhere else now, with everything below it.
    async moved(from: string, to: string) {
      await Promise.all(busy.values());
      for (const [path, hash] of [...bases]) {
        if (path !== from && !isBelow(path, from)) continue;
        bases.delete(path);
        forget(path);
        const target = to + path.slice(from.length);
        // Unsaved text over there started from what was there before.
        if (!documentOf(target)?.isDirty) bases.set(target, hash);
      }
    },

    // Keep the base of unsaved text, also when the home says goodbye.
    clear() {
      for (const path of bases.keys())
        if (!documentOf(path)?.isDirty) bases.delete(path);
      versions.clear();
    },
  };
}
