import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import { cached } from "./cache.ts";

export type ThingNote = {
  text: string;
  // Nobody when that person is no longer a user of the home.
  writtenBy?: string;
  writtenAt?: Date;
  changedBy?: string;
  changedAt?: Date;
  // Kept by an entity ID that another entity can have had before.
  possible: boolean;
};
export type ThingNotes = { total: number; notes: ThingNote[] };

function moment(value: unknown) {
  if (typeof value !== "string") return;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function name(value: unknown) {
  return (typeof value === "string" && value.trim()) || undefined;
}

function thingNotes(value: unknown): ThingNotes | undefined {
  if (!mapping(value) || !Array.isArray(value.things)) return;
  const [thing] = value.things as unknown[];
  if (!mapping(thing) || !Array.isArray(thing.notes)) return;

  const notes = thing.notes.flatMap((note: unknown) =>
    mapping(note) && typeof note.text === "string" && note.text.trim()
      ? {
          text: note.text.trim(),
          writtenBy: name(note.written_by),
          writtenAt: moment(note.written_at),
          changedBy: name(note.changed_by),
          changedAt: moment(note.changed_at),
          possible: note.possible === true,
        }
      : [],
  );
  if (!notes.length) return;
  const total = Number.isSafeInteger(thing.total) ? Number(thing.total) : 0;
  return { total: Math.max(total, notes.length), notes };
}

// What people wrote down about a thing in the house. It stays in memory, and
// goes with the connection it came from.
export function noteReader(client: Pick<EditorClient, "request">) {
  const known = new Map<string, () => Promise<ThingNotes | undefined>>();
  return (kind: TargetKind, id: string) => {
    const key = kind + ":" + id;
    let load = known.get(key);
    if (!load) {
      load = cached(
        async () =>
          thingNotes(
            await client.request("spook/editor/notes", {
              things: [{ kind, id }],
            }),
          ),
        30_000,
      );
      if (known.size >= 128) known.delete(known.keys().next().value!);
      known.set(key, load);
    }
    return load();
  };
}
