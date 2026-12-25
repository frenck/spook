import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { QuickPickItem } from "vscode";
import { parse } from "yaml";

import type { Remote } from "../../../src/connection/session.ts";
import type { BlueprintKind } from "../../../src/editor/blueprints/catalog.ts";
import { useDutch } from "../../dutch.ts";

const stub =
  "data:text/javascript," + encodeURIComponent("export const window={};");
const { window } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { prepareBlueprint } =
  await import("../../../src/editor/blueprints/create.ts");
hooks.deregister();

const path = "test/hall.yaml";
const name = "Hallway: motion #1";
function fixture(
  kind: BlueprintKind,
  input: Record<string, unknown>,
  installed: Record<string, unknown> = {
    [path]: { metadata: { name, domain: kind, input } },
  },
) {
  const calls: unknown[] = [];
  const remote = {
    name: "My home",
    home: "https://example.test/",
    address: "https://example.test/",
    client: {
      async request(type: string, fields: unknown) {
        calls.push([type, fields]);
        return installed;
      },
    },
  } as unknown as Remote;
  let active = true;
  const picks: string[] = [];
  const messages: string[] = [];
  window.showInformationMessage = (message: string) => messages.push(message);
  window.showQuickPick = (items: QuickPickItem[]) => {
    picks.push(items[0].label);
    return items[0];
  };
  return {
    run: () => prepareBlueprint(remote, kind, () => active),
    calls,
    picks,
    messages,
    disconnect() {
      active = false;
    },
  };
}

test("empty or unusable catalogs identify the home and kind without opening a picker", async () => {
  for (const kind of ["automation", "script"] as const) {
    for (const installed of [{}, { [path]: { error: "private details" } }]) {
      const h = fixture(kind, {}, installed);
      assert.equal(await h.run(), undefined);
      assert.deepEqual(h.calls, [["blueprint/list", { domain: kind }]]);
      assert.deepEqual(h.picks, []);
      assert.deepEqual(h.messages, [
        `No usable ${kind} blueprints were found on My home.`,
      ]);
    }
  }
});

test("a stale home neither requests a catalog nor reports a late empty result", async () => {
  const stale = fixture("script", {}, {});
  stale.disconnect();
  assert.equal(await stale.run(), undefined);
  assert.deepEqual(stale.calls, []);
  assert.deepEqual(stale.messages, []);

  const pending = fixture("script", {}, {});
  const result = pending.run();
  pending.disconnect();
  assert.equal(await result, undefined);
  assert.deepEqual(pending.calls, [["blueprint/list", { domain: "script" }]]);
  assert.deepEqual(pending.picks, []);
  assert.deepEqual(pending.messages, []);
});

test("one blueprint choice produces editable YAML with only visible required inputs", async () => {
  for (const kind of ["automation", "script"] as const) {
    const { run, calls, picks } = fixture(kind, {
      enabled: { default: true },
      delay: { default: 0 },
      scene: { visible: false },
      settings: {
        visible: { field: "enabled", value: true },
        input: {
          on: { name: "Turn on" },
          lamp: { selector: { entity: { domain: "light" } } },
          hidden: { visible: { field: "enabled", value: false } },
        },
      },
    });
    const draft = await run();
    assert.ok(draft);
    assert.deepEqual(picks, [name]);
    assert.deepEqual(calls, [["blueprint/list", { domain: kind }]]);
    assert.deepEqual(parse(draft.text), {
      alias: name,
      use_blueprint: { path, input: { on: null, lamp: null } },
    });
    assert.ok(
      draft.text.slice(0, draft.offset).endsWith('  input:\n    "on": '),
    );
    assert.equal(draft.text.slice(draft.offset), "\n    lamp: \n");
    assert.doesNotMatch(draft.text, /^\s*#/m);
  }
});

test("without required inputs, leave an empty map and focus the alias", async () => {
  const { run } = fixture("script", {
    mode: { default: null },
    delay: { visible: false },
  });
  const draft = await run();
  assert.ok(draft);
  assert.match(draft.text, /\n {2}input: \{\}\n$/);
  assert.equal(draft.offset, draft.text.indexOf("\n"));
  assert.deepEqual(parse(draft.text), {
    alias: name,
    use_blueprint: { path, input: {} },
  });
});

test("cancelling or changing homes discards the selection without a write", async () => {
  for (const reason of ["cancel", "switch"]) {
    const { run, calls, disconnect } = fixture("automation", {});
    window.showQuickPick = (items: QuickPickItem[]) => {
      if (reason === "cancel") return;
      disconnect();
      return items[0];
    };
    assert.equal(await run(), undefined);
    assert.deepEqual(calls, [["blueprint/list", { domain: "automation" }]]);
  }
});

test("Dutch blueprint guidance leaves the requested domain unchanged", async (context) => {
  useDutch(context);
  const h = fixture("automation", {}, {});
  await h.run();
  assert.deepEqual(h.calls, [["blueprint/list", { domain: "automation" }]]);
  assert.deepEqual(h.messages, [
    "Op My home zijn geen bruikbare blueprints voor automatiseringen gevonden.",
  ]);
});
