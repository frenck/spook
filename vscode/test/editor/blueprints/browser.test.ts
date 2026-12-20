import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, QuickPickItem, QuickPickOptions } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";

const api =
  "data:text/javascript,export const commands={},window={},workspace={}";
const { commands, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { registerBlueprintBrowser } =
  await import("../../../src/editor/blueprints/browser.ts");
hooks.deregister();

function fixture(change?: "load" | "pick" | "cancel" | "partial") {
  const calls: string[] = [];
  const picks: { items: QuickPickItem[]; options: QuickPickOptions }[] = [];
  const notices: string[] = [];
  let browse!: () => Promise<void>;
  workspace.isTrusted = true;
  commands.registerCommand = (id: string, handler: typeof browse) => {
    assert.equal(id, "spook.browseBlueprints");
    browse = handler;
    return { dispose() {} };
  };
  window.showInformationMessage = window.showWarningMessage = (text: string) =>
    notices.push(text);
  window.showQuickPick = (
    items: QuickPickItem[],
    options: QuickPickOptions,
  ) => {
    picks.push({ items, options });
    if (change === "pick") current = { ...remote };
    if (change !== "cancel") return items.at(-1);
  };
  const remote = {
    name: "Test",
    home: "https://example.org/",
    client: {
      async request(type: string, { domain }: { domain: string }) {
        calls.push(type + ":" + domain);
        if (change === "load") current = { ...remote };
        if (change === "partial" && domain === "automation") throw new Error();
        return {
          "owner/lighting.yaml": {
            metadata: {
              domain,
              name: "Lighting",
              description: "Light controls",
              input:
                domain === "automation"
                  ? {}
                  : {
                      light: { name: "Lamp", selector: { entity: {} } },
                      level: {
                        name: "Brightness",
                        selector: { number: {} },
                        description: "Choose\nbrightness $(alert)",
                        default: "PRIVATE_DEFAULT",
                      },
                    },
            },
          },
        };
      },
    },
  } as unknown as Remote;
  let current = remote;
  registerBlueprintBrowser(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => current,
  );
  return { browse, picks, calls, notices };
}

test("browse both blueprint domains and inspect only read-only input metadata", async () => {
  const { browse, picks, calls, notices } = fixture();
  await browse();
  assert.deepEqual(calls, [
    "blueprint/list:automation",
    "blueprint/list:script",
  ]);
  assert.deepEqual(notices, []);
  assert.equal(picks.length, 2);
  assert.equal(picks[0].options.matchOnDescription, true);
  assert.deepEqual(
    picks[0].items.map((item) => item.description),
    ["automation · owner/lighting.yaml", "script · owner/lighting.yaml"],
  );
  assert.equal(picks[0].items[0].label, "Lighting");
  assert.equal(picks[0].items[0].detail, "Light controls");
  const [light, level] = picks[1].items;
  assert.equal(light.label, "Lamp");
  assert.equal(light.description, "light · Required · entity");
  assert.equal(level.description, "level · Optional · number");
  assert.match(level.detail!, /brightness/);
  assert.doesNotMatch(level.detail!, /\$\(|\n/);
  assert.doesNotMatch(JSON.stringify(picks), /PRIVATE_DEFAULT/);
});

test("cancel and home replacements stop browsing before revealing inputs", async () => {
  for (const change of ["load", "pick", "cancel"] as const) {
    const { browse, picks, notices } = fixture(change);
    await browse();
    assert.equal(picks.length, change === "load" ? 0 : 1);
    assert.deepEqual(notices, []);
  }
});

test("a failed domain still allows inspection of the remaining catalog", async () => {
  const { browse, picks } = fixture("partial");
  await browse();
  assert.match(picks[0].options.title!, /Partial/);
  assert.equal(picks[0].items.length, 1);
  assert.equal(picks[1].items[0].label, "Lamp");
});

test("untrusted workspaces do not fetch blueprint metadata", async () => {
  const { browse, calls } = fixture();
  workspace.isTrusted = false;
  await browse();
  assert.deepEqual(calls, []);
});
