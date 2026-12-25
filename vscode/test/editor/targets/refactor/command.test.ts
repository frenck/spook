import assert from "node:assert/strict";
import test from "node:test";

import type { ExtensionContext } from "vscode";

import { targetRegistry } from "../../../../src/editor/targets/target-registry.ts";
import { fakeDocument } from "../../../document.ts";
import { useDutch } from "../../../dutch.ts";
import { fakeVscode } from "../../../fake-vscode.ts";
import { fakeRemote } from "../../../home.ts";

const { commands, window, workspace } = fakeVscode({
  window: {
    withProgress: (_, fn) => fn({}, {}),
    showInformationMessage() {},
    createQuickPick() {
      return {
        onDidTriggerItemButton() {},
        onDidHide() {},
        onDidAccept(fn: any) {
          this.accept = fn;
        },
        show() {
          this.selectedItems = this.items;
          this.accept();
        },
        dispose() {},
      };
    },
  },
  workspace: {
    registerTextDocumentContentProvider() {},
    onDidCloseTextDocument() {},
  },
});

const { registerReplacement } =
  await import("../../../../src/editor/targets/refactor/command.ts");

function inventory(rename?: string, reused = false) {
  return {
    registry: targetRegistry({
      entities: [
        "light.new",
        "light.other",
        ...(reused ? ["light.old"] : []),
      ].map((id) => ({ id })),
      entity_renames: rename ? { "light.old": rename } : {},
    }),
    states: new Map(),
  };
}

async function replace(
  latest: ReturnType<typeof inventory>,
  pick = "light.new",
  history = true,
) {
  const text =
    "sequence:\n  - action: light.turn_on\n    target: {entity_id: light.old}\n";
  const uri = { scheme: "spook", toString: () => "spook://test" };
  const doc = fakeDocument(text, { uri });
  const remote = fakeRemote({
    home: "test",
    capabilities: ["editor.search"],
    request: async () => ({ files: [], truncated: false }),
  });
  let refreshed = false,
    applied = false;
  const warnings: string[] = [];
  window.activeTextEditor = { document: doc };
  let evidence = "",
    confirmation = "";
  window.showQuickPick = (items: { id: string; detail: string }[]) => {
    assert.equal(items[0].id, "light.new");
    evidence = items[0].detail;
    return items.find((item) => item.id === pick);
  };
  window.showWarningMessage = (
    message: string,
    options?: { detail: string },
    accept?: string,
  ) => {
    if (options) {
      confirmation = options.detail;
      return accept;
    }
    warnings.push(message);
  };
  workspace.openTextDocument = async () => doc;
  workspace.applyEdit = async () => {
    applied = true;
    return true;
  };
  const data = {
    inventory: async () =>
      refreshed ? latest : inventory(history ? "light.new" : undefined),
    invalidateTargets() {
      refreshed = true;
    },
  };
  registerReplacement(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      current: () => remote,
      targets: {
        resolve: async () => ({
          data,
          current: () => true,
          refs: [{ start: 0, end: 9, id: "light.old", kind: "entity" }],
        }),
        renamed: () => "light.new",
      },
      openFiles: () => [
        { key: "demo", ref: { kind: "script", id: "script.demo" }, text },
      ],
      files: {
        referenceUri: async () => uri,
        lookup: () => ({ home: "test", key: "demo", kind: "script" }),
      },
    } as unknown as Parameters<typeof registerReplacement>[1],
  );
  await commands["spook.replaceAcrossFiles"](uri, 1, 0);
  assert.ok(refreshed, warnings.join(" "));
  return { applied, warnings, evidence, confirmation };
}

test("a confirmed rename must remain valid even if the old session hint survives", async () => {
  for (const latest of [
    inventory(),
    inventory("light.other"),
    inventory(undefined, true),
  ]) {
    const { applied, warnings } = await replace(latest);
    assert.equal(applied, false);
    assert.match(warnings[0], /rename changed/);
  }
});

test("reusing the old ID as a state invalidates an observed rename", async () => {
  const latest = inventory();
  latest.states.set("light.old", { state: "on" });
  const result = await replace(latest, "light.new", false);
  assert.equal(result.applied, false);
  assert.match(result.warnings[0], /rename changed/);
});

test("a remaining state alone cannot confirm a renamed destination", async () => {
  const latest = inventory();
  latest.registry = targetRegistry({ entities: [{ id: "light.other" }] });
  latest.states.set("light.new", { id: "light.new", state: "on" });
  const result = await replace(latest, "light.new", false);
  assert.equal(result.applied, false);
  assert.match(result.warnings[0], /rename changed/);
});

test("an unchanged rename or independent manual selection still applies", async () => {
  const result = await replace(inventory("light.new"));
  assert.equal(result.applied, true);
  assert.match(result.evidence, /Renamed in Home Assistant/);
  assert.equal((await replace(inventory(), "light.new", false)).applied, true);
  assert.equal((await replace(inventory(), "light.other")).applied, true);
});

test("Dutch replacement confirms the scope while retaining the registry ID", async (context) => {
  useDutch(context);
  const result = await replace(inventory("light.new"));
  assert.equal(result.applied, true);
  assert.match(result.evidence, /Hernoemd in Home Assistant/);
  assert.match(result.confirmation, /Beheerde concepten/);
});
