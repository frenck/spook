import assert from "node:assert/strict";
import test from "node:test";

import type { HomeData } from "../../../src/editor/home/home-data.ts";
import { scriptLookup } from "../../../src/editor/navigation/script-lookup.ts";
import { scriptIdentities } from "../../../src/editor/scripts/identities.ts";

function fixture() {
  let snapshot = scriptIdentities([
    { entity_id: "script.lamp", ownership: "file", script_key: "porch" },
  ]);
  const home = {
    supportsScriptIdentities: true,
    scripts: async () => snapshot,
  } as HomeData;
  let active: HomeData | undefined = home;
  let current = true;
  const lookup = scriptLookup(
    async () => active,
    () => current,
  );
  return {
    lookup,
    home,
    disconnect() {
      active = undefined;
    },
    switchHome() {
      active = { ...home };
    },
    invalidate() {
      snapshot = scriptIdentities([]);
    },
    cancel() {
      current = false;
    },
  };
}

test("navigation refuses a change of folder, home or ownership during file reads", async () => {
  for (const change of [
    "disconnect",
    "switchHome",
    "invalidate",
    "cancel",
  ] as const) {
    const f = fixture();
    assert.equal(
      (await f.lookup.read())?.action("script.lamp"),
      "script.porch",
    );
    assert.equal(await f.lookup.valid(), true);
    f[change]();
    assert.equal(await f.lookup.valid(), false, change);
  }
});

test("local lookups remain lazy and an older home does not receive a request", async () => {
  let calls = 0;
  let reads = 0;
  const lookup = scriptLookup(
    async () => {
      calls++;
      return {
        supportsScriptIdentities: false,
        scripts: async () => {
          reads++;
          return scriptIdentities([]);
        },
      } as HomeData;
    },
    () => true,
  );
  assert.equal(await lookup.valid(), true);
  assert.equal(calls, 0);
  assert.equal(await lookup.read(), undefined);
  assert.equal(reads, 0);
});

test("a home switch during the final registry check invalidates results", async () => {
  const f = fixture();
  const ids = await f.lookup.read();
  assert.ok(ids);
  f.home.scripts = async () => {
    f.switchHome();
    return ids;
  };
  assert.equal(await f.lookup.valid(), false);
});
