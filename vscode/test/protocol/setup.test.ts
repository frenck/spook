import assert from "node:assert/strict";
import test from "node:test";

import { diagnoseSetup } from "../../src/protocol/setup.ts";

function diagnose(entry: object) {
  return diagnoseSetup(
    async <T>(type: string) =>
      ({
        "auth/current_user": { is_admin: true },
        "manifest/get": { domain: "spook" },
        "config_entries/get": [{ domain: "spook", ...entry }],
      })[type] as T,
  );
}

test("disabling a still-loaded entry does not suggest updating Spook", async () => {
  for (const state of ["loaded", "unload_in_progress", "not_loaded"]) {
    await assert.rejects(diagnose({ state, disabled_by: "user" }), {
      issue: "disabled",
      starting: false,
    });
  }
});

test("ignored or failed entries do not give instructions to enable Spook", async () => {
  for (const entry of [
    { state: "not_loaded", source: "ignore", disabled_by: "user" },
    { state: "setup_error" },
  ])
    await assert.rejects(diagnose(entry), {
      issue: "inactive",
      starting: false,
    });
});

test("only retry a real reload, not an ignored entry", async () => {
  await assert.rejects(
    diagnose({ state: "unload_in_progress", disabled_by: null }),
    {
      issue: "inactive",
      starting: true,
    },
  );
  await assert.rejects(diagnose({ state: "not_loaded", source: "ignore" }), {
    issue: "inactive",
    starting: false,
  });
});
