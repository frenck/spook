import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import type { Remote } from "../../../../src/connection/session.ts";
import type { ManagedDocument } from "../../../../src/editor/drafts/draft.ts";
import type { LocalDraft } from "../../../../src/editor/drafts/restore.ts";
import { checkRevisions } from "../../../../src/editor/workspace/changes/revisions.ts";

const remote = { home: "https://kitchen.local/" } as Remote;
function draft(id: string): LocalDraft {
  return {
    id,
    home: remote.home,
    key: "key-" + id,
    ref: { kind: "script", id: "script." + id },
    revision: "original",
    dirty: false,
  };
}
function saved(id: string): ManagedDocument {
  return {
    key: "key-" + id,
    revision: "original",
    ownership: "managed",
    config: {},
  };
}

test("compare keys before revisions and isolate failed reads", async () => {
  const entries = ["same", "modified", "reused", "gone", "last"].map(draft);
  const result = await checkRevisions(
    remote,
    entries,
    {
      async open(_, ref) {
        const id = ref.id.slice("script.".length);
        if (id === "gone") throw new Error("private");
        if (id === "reused") return saved("different");
        if (id === "modified") return { ...saved(id), revision: "next" };
        return saved(id);
      },
    },
    () => true,
  );
  assert.deepEqual(
    result,
    new Map([
      ["same", "current"],
      ["modified", "changed"],
      ["reused", "replaced"],
      ["gone", "unavailable"],
      ["last", "current"],
    ]),
  );
});

test("read each eligible opaque ID once, including dirty buffers", async () => {
  const item = { ...draft("lamp"), id: "opaque-id", dirty: true };
  const calls: string[] = [];
  const result = await checkRevisions(
    remote,
    [
      { ...item, home: "https://other.local/" },
      { ...draft("pending"), key: "new:uuid", revision: "creating" },
      { ...draft("old"), revision: undefined },
      { ...draft("empty"), revision: "" },
      item,
      { ...item },
    ],
    {
      async open(home, ref) {
        calls.push(home + ref.id);
        return saved("lamp");
      },
    },
    () => true,
  );
  assert.deepEqual(calls, ["https://kitchen.local/script.lamp"]);
  assert.deepEqual(result, new Map([["opaque-id", "current"]]));
});

test("keep at most three requests in flight, replenishing slots as they finish", async () => {
  const entries = Array.from({ length: 9 }, (_, i) => draft(String(i)));
  let active = 0,
    peak = 0;
  const result = await checkRevisions(
    remote,
    entries,
    {
      async open(_, ref) {
        peak = Math.max(peak, ++active);
        await setImmediate();
        active--;
        return saved(ref.id.slice("script.".length));
      },
    },
    () => true,
  );
  assert.equal(peak, 3);
  assert.equal(result.size, entries.length);
});

test("cancel before reading or mid-flight without publishing partial results", async () => {
  const entries = Array.from({ length: 9 }, (_, i) => draft(String(i)));
  let calls = 0;
  let active = false;
  const api = {
    async open() {
      calls++;
      await Promise.resolve();
      active = false;
      return saved("0");
    },
  };
  assert.deepEqual(
    await checkRevisions(remote, entries, api, () => active),
    new Map(),
  );
  assert.equal(calls, 0);
  active = true;
  assert.deepEqual(
    await checkRevisions(remote, entries, api, () => active),
    new Map(),
  );
  assert.equal(calls, 3);
  active = true;
  assert.deepEqual(
    await checkRevisions(remote, entries.slice(0, 1), api, () => active),
    new Map(),
  );
  assert.equal(calls, 4);
});

test("separate missing and non-editable documents from transient check failures", async () => {
  const codes = [
    "not_found",
    "not_editable",
    "document_replaced",
    "timeout",
    "disconnected",
    "unauthorized",
  ];
  const result = await checkRevisions(
    remote,
    codes.map(draft),
    {
      async open(_, ref) {
        throw Object.assign(new Error("private"), {
          code: ref.id.slice("script.".length),
        });
      },
    },
    () => true,
  );
  assert.deepEqual(
    result,
    new Map([
      ["not_found", "inaccessible"],
      ["not_editable", "inaccessible"],
      ["document_replaced", "replaced"],
      ["timeout", "unavailable"],
      ["disconnected", "unavailable"],
      ["unauthorized", "unavailable"],
    ]),
  );
});
