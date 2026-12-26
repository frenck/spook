import assert from "node:assert/strict";
import test from "node:test";

import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import { fakeVscode } from "../../../fake-vscode.ts";
import { fakeRemote } from "../../../home.ts";

fakeVscode();
const { entityLocator } =
  await import("../../../../src/editor/navigation/entities/locate.ts");

function host(inFolder: string[] = []) {
  const asked: string[] = [];
  const state = { valid: true, fresh: true, refuses: false };
  const rows = [
    { entity_id: "automation.porch", ownership: "managed" },
    { entity_id: "automation.door", ownership: "file" },
    { entity_id: "script.bedtime", ownership: "managed", script_key: "night" },
  ];
  const remote = fakeRemote({
    capabilities: ["editor.ownership"],
    request: async () => rows,
  });
  const data = {
    supportsScriptIdentities: true,
    scripts: async () => ({ action: () => "script.night" }),
  } as unknown as HomeData;
  const find = async (name: string) => {
    asked.push(name);
    if (!inFolder.includes(name)) return;
    return { location: "folder " + name, current: () => state.fresh } as any;
  };
  const locate = entityLocator({
    api: {
      async open(_, { kind, id }) {
        if (state.refuses) throw new Error("Gone");
        return `${kind} ${id}` as any;
      },
    },
    files: { attach: async (_, __, item) => ("draft " + item) as any },
    definitions: {
      find: (_, __, id) => find(id),
      findScript: (_, action) => find(action),
    },
    summary: { location: (_, { id }) => ("summary " + id) as any },
  });
  return {
    asked,
    state,
    async go(id: string) {
      const entity = { id, state: "on" };
      const found: any = await locate(remote, data, entity, () => state.valid);
      return found?.uri ?? found;
    },
  };
}

test("a linked folder comes first, with the key of a script", async () => {
  const h = host(["automation.porch", "script.night", "light.hall"]);
  assert.equal(await h.go("automation.porch"), "folder automation.porch");
  assert.equal(await h.go("script.bedtime"), "folder script.night");
  assert.equal(await h.go("light.hall"), "folder light.hall");
  h.state.fresh = false;
  assert.equal(await h.go("light.hall"), undefined);
});

test("what the home keeps opens as a draft, and the rest has a page", async () => {
  const h = host();
  assert.equal(
    await h.go("automation.porch"),
    "draft automation automation.porch",
  );
  assert.equal(await h.go("script.bedtime"), "draft script script.bedtime");
  assert.equal(await h.go("automation.door"), "summary automation.door");
  assert.equal(await h.go("light.hall"), "summary light.hall");

  h.state.refuses = true;
  assert.equal(await h.go("automation.porch"), "summary automation.porch");
  h.state.valid = false;
  assert.equal(await h.go("automation.porch"), undefined);
});
