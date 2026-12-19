import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import {
  savedFiles,
  searchFiles,
  deletionImpact,
  type SearchFile,
} from "../../../src/editor/search/home-search.ts";

const script = {
  kind: "script",
  id: "script.wake",
  key: "wake",
  revision: "one",
  config: { sequence: [{ action: "script.wake" }] },
};
const automation = {
  kind: "automation",
  id: "automation.start",
  key: "wake",
  revision: "two",
  config: { actions: [{ action: "script.wake" }] },
};
function remote(files: unknown[], truncated = false) {
  return {
    client: {
      result: { capabilities: ["editor.search"] },
      async request(type: string, fields: unknown) {
        assert.equal(type, "spook/editor/search");
        assert.deepEqual(fields, { query: "script.wake" });
        return { files, truncated };
      },
    },
  } as unknown as Remote;
}

test("open edits replace saved mentions and add matches from other buffers", async () => {
  const saved = await savedFiles(remote([script, automation]), "script.wake");
  const dashboard: SearchFile = {
    ref: { kind: "dashboard", id: "my-home" },
    key: "my-home",
    text: "entity: script.wake",
  };
  const result = searchFiles(
    saved,
    [{ ...saved.files[0], text: "sequence: []" }, dashboard],
    "script.wake",
    "reference",
  );
  assert.deepEqual(
    result.hits.map((hit) => hit.file.ref.id),
    ["automation.start", "my-home"],
  );
  assert.equal(result.truncated, false);
});
test("reject bad results, duplicate identities and missing capabilities", async () => {
  for (const files of [
    [script, script],
    [{ ...script, config: [] }],
    [{ ...script, id: "script.a/../b" }],
    [{ ...script, revision: null }],
  ]) {
    await assert.rejects(savedFiles(remote(files), "script.wake"));
  }
  const old = remote([]);
  old.client.result.capabilities = [];
  await assert.rejects(savedFiles(old, "script.wake"), /Update Spook/);
  for (const query of ["", "   ", "multiple\nlines", "a".repeat(201)])
    await assert.rejects(savedFiles(remote([]), query), /200/);
});
test("server and editor caps both indicate partial results, exact fits stay complete", async () => {
  const all = await savedFiles(remote([script, automation]), "script.wake");
  assert.equal(searchFiles(all, [], "script.wake", "text", 2).truncated, false);
  assert.equal(searchFiles(all, [], "script.wake", "text", 1).truncated, true);
  assert.equal(
    searchFiles({ ...all, truncated: true }, [], "none", "text").truncated,
    true,
  );
});
test("deletion checks saved references, excluding only the exact target", async () => {
  const impact = await deletionImpact(
    remote([script, automation], true),
    { kind: "script", id: "script.wake" },
    "wake",
  );
  assert.deepEqual(
    impact.result.hits.map((hit) => hit.file.ref.id),
    ["automation.start"],
  );
  assert.match(impact.detail, /automation.start/);
  assert.match(impact.detail, /partial/);
});
test("dashboard links match a complete path segment", () => {
  const file: SearchFile = {
    ref: { kind: "dashboard", id: "other" },
    key: "other",
    text: "path: /my-home-lab/3\nurl: /my-home/2\nurl: /my-home?x=3",
  };
  const result = searchFiles(
    { files: [file], truncated: false },
    [],
    "/my-home",
    "dashboard",
  );
  assert.deepEqual(
    result.hits.map((hit) => hit.match.line),
    [1, 2],
  );
});
