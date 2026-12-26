import assert from "node:assert/strict";
import test from "node:test";

import { homeData } from "../../../src/editor/home/home-data.ts";

function home(answer: () => unknown, capabilities = ["editor.notes"]) {
  const asked: unknown[] = [];
  const data = homeData(
    {
      async request<T>(type: string, fields?: Record<string, unknown>) {
        asked.push([type, fields]);
        return answer() as T;
      },
    },
    capabilities,
  );
  return { data, asked };
}

const note = {
  text: " The reading lamp. ",
  written_by: "Anna",
  written_at: "2026-12-03T10:00:00+00:00",
  changed_by: null,
  changed_at: null,
  possible: false,
};

test("an older Spook is never asked for notes", () => {
  const { data, asked } = home(() => undefined, []);
  assert.equal(data.notesOn, undefined);
  assert.deepEqual(asked, []);
});

test("read the notes on one thing once", async () => {
  const { data, asked } = home(() => ({
    things: [{ kind: "entity", id: "light.hall", total: 5, notes: [note] }],
  }));
  const [found] = await Promise.all([
    data.notesOn!("entity", "light.hall"),
    data.notesOn!("entity", "light.hall"),
  ]);
  assert.deepEqual(found, {
    total: 5,
    notes: [
      {
        text: "The reading lamp.",
        writtenBy: "Anna",
        writtenAt: new Date("2026-12-03T10:00:00Z"),
        changedBy: undefined,
        changedAt: undefined,
        possible: false,
      },
    ],
  });
  await data.notesOn!("area", "light.hall");
  assert.deepEqual(asked, [
    ["spook/editor/notes", { things: [{ kind: "entity", id: "light.hall" }] }],
    ["spook/editor/notes", { things: [{ kind: "area", id: "light.hall" }] }],
  ]);
});

test("an answer without notes, or one that makes no sense, is no notes", async () => {
  for (const answer of [
    undefined,
    {},
    { things: [] },
    { things: [{ total: 1 }] },
    { things: [{ total: 0, notes: [] }] },
    { things: [{ total: 2, notes: [{ text: " " }, { text: 5 }, null] }] },
  ]) {
    const { data } = home(() => answer);
    assert.equal(await data.notesOn!("area", "study"), undefined);
  }
});

test("a failed read is tried again the next time", async () => {
  let fails = true;
  const { data, asked } = home(() => {
    if (fails) throw new Error("away");
    return { things: [{ total: 1, notes: [note] }] };
  });
  await assert.rejects(data.notesOn!("area", "study"));
  fails = false;
  assert.equal((await data.notesOn!("area", "study"))?.total, 1);
  assert.equal(asked.length, 2);
});
