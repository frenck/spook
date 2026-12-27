import type { Memento } from "vscode";

import { t } from "../../i18n.ts";
import { writeDown } from "../../written.ts";
import type { DocumentRef } from "../drafts/draft.ts";
import { documentReference, sameReference } from "../drafts/kinds.ts";

const limit = 10;
export const pinLimit = 30;

// The editor and desktop connection commands share the same memento.
// Clearing a forgotten home's pins must follow any pending pin writes.
type Storage = Pick<Memento, "get" | "update">;
const writes = new WeakMap<Storage, Promise<void>>();

export function recentDocuments({ globalState }: { globalState: Storage }) {
  const key = (home: string) => "spook.recentDocuments:" + home;
  const pinKey = (home: string) => "spook.pinnedDocuments:" + home;

  function read(storageKey: string, maximum: number): DocumentRef[] {
    const stored = globalState.get<unknown>(storageKey);
    if (!Array.isArray(stored)) return [];
    const result: DocumentRef[] = [];
    for (const value of stored) {
      const ref = documentReference(value);
      if (ref && !result.some((item) => sameReference(item, ref)))
        result.push(ref);
      if (result.length === maximum) break;
    }
    return result;
  }

  const list = (home: string) => read(key(home), limit);
  const pins = (home: string) => read(pinKey(home), pinLimit);

  // Report explicit pin failures to the caller without blocking later writes.
  function enqueue(change: () => PromiseLike<void>) {
    const result = (writes.get(globalState) ?? Promise.resolve()).then(change);
    // The caller gets the error, not the next write in line.
    writes.set(
      globalState,
      result.catch(() => {}),
    );
    return result;
  }

  async function setPinned(
    home: string,
    document: DocumentRef,
    pinned: boolean,
  ) {
    const ref = documentReference(document);
    if (!ref)
      throw new Error(
        t("Choose a saved automation, script, scene or dashboard."),
      );
    return enqueue(async () => {
      const current = pins(home);
      const others = current.filter((item) => !sameReference(item, ref));
      const alreadyPinned = others.length !== current.length;
      if (pinned === alreadyPinned) return;
      if (pinned && current.length >= pinLimit)
        throw new Error(
          t(
            "This home already has {0} pinned items. Unpin one first.",
            pinLimit,
          ),
        );
      await globalState.update(
        pinKey(home),
        pinned ? [ref, ...current] : others,
      );
    });
  }

  function clearPins(home: string) {
    return enqueue(() => globalState.update(pinKey(home), undefined));
  }

  function record(home: string, document: DocumentRef) {
    // A caller may pass a richer object. Never persist its other fields.
    const ref = documentReference(document);
    if (!ref) return Promise.resolve();
    return enqueue(async () => {
      const others = list(home).filter((item) => !sameReference(item, ref));
      await globalState.update(key(home), [ref, ...others].slice(0, limit));
    }).catch(() => {
      // Remembering an item is optional. Opening its document has already succeeded.
    });
  }

  // Two homes that become one, the one that stays first.
  function together(read: typeof pins, from: string, into: string) {
    const kept = read(into);
    return [
      ...kept,
      ...read(from).filter(
        (ref) => !kept.some((other) => sameReference(ref, other)),
      ),
    ];
  }

  const tooMany = (from: string, into: string) =>
    Math.max(0, together(pins, from, into).length - pinLimit);

  function adopt(from: string, into: string) {
    return enqueue(async () => {
      await writeDown(globalState, pinKey(into), () =>
        together(pins, from, into),
      );
      await writeDown(globalState, key(into), () =>
        together(list, from, into).slice(0, limit),
      );
    });
  }

  return { record, list, pins, setPinned, clearPins, tooMany, adopt };
}
