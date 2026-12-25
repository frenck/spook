import type { Memento } from "vscode";

import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { writeDown } from "../../written.ts";
import type { DocumentRef } from "../drafts/draft.ts";

const same = (left: DocumentRef, right: DocumentRef) =>
  left.kind === right.kind && left.id === right.id;

const limit = 10;
export const pinLimit = 30;

// The editor and desktop connection commands share the same memento.
// Clearing a forgotten home's pins must follow any pending pin writes.
type Storage = Pick<Memento, "get" | "update">;
const writes = new WeakMap<Storage, Promise<void>>();

function reference(value: unknown): DocumentRef | undefined {
  if (!mapping(value)) return;
  const { kind, id } = value;
  if (typeof id !== "string") return;
  if (kind === "dashboard" && /^[a-z0-9_-]+$/.test(id)) return { kind, id };
  if (kind === "automation" && /^automation\.[a-z0-9_]+$/.test(id))
    return { kind, id };
  if (kind === "scene" && /^scene\.[a-z0-9_]+$/.test(id)) return { kind, id };
  if (kind === "script" && /^script\.[a-z0-9_]+$/.test(id)) return { kind, id };
  return;
}

export function recentDocuments({ globalState }: { globalState: Storage }) {
  const key = (home: string) => "spook.recentDocuments:" + home;
  const pinKey = (home: string) => "spook.pinnedDocuments:" + home;

  function read(storageKey: string, maximum: number): DocumentRef[] {
    const stored = globalState.get<unknown>(storageKey);
    if (!Array.isArray(stored)) return [];
    const result: DocumentRef[] = [];
    for (const value of stored) {
      const ref = reference(value);
      if (
        ref &&
        !result.some((item) => item.kind === ref.kind && item.id === ref.id)
      )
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
    const ref = reference(document);
    if (!ref)
      throw new Error(
        t("Choose a saved automation, script, scene or dashboard."),
      );
    return enqueue(async () => {
      const current = pins(home);
      const others = current.filter(
        (item) => item.kind !== ref.kind || item.id !== ref.id,
      );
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
    const ref = reference(document);
    if (!ref) return Promise.resolve();
    return enqueue(async () => {
      const others = list(home).filter(
        (item) => item.kind !== ref.kind || item.id !== ref.id,
      );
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
      ...read(from).filter((ref) => !kept.some((other) => same(ref, other))),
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
