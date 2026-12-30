import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import type { ExtensionContext, WorkspaceFolder } from "vscode";

import { workspaceFolder } from "../editor/configuration/files.ts";
import { fakeVscode } from "../fake-vscode.ts";
import { fakeMemento } from "../storage.ts";

fakeVscode();
const { keepLink, linkedHome, shareLinks } =
  await import("../../src/connection/folder-link.ts");

const [house, cabin] = ["https://house.example/", "https://cabin.example/"];
const [one, two] = ["share", "checkout"].map((name) => workspaceFolder(name));

function windowWith(...links: [WorkspaceFolder, string][]) {
  const values = links.map(([folder, home]): [string, string] => [
    "spook.configurationHome:" + folder.uri.toString(),
    home,
  ]);
  return {
    globalState: fakeMemento(),
    workspaceState: fakeMemento(
      new Map([...values, ["spook.connectedHome", house]]),
    ),
  } as unknown as ExtensionContext;
}

test("links from before count in every workspace, right away", async () => {
  const context = windowWith([one, house], [two, cabin]);
  shareLinks(context);
  assert.equal(linkedHome(context.globalState, one, false), house);
  assert.equal(linkedHome(context.globalState, two, false), cabin);

  await setImmediate();
  assert.deepEqual(context.workspaceState.keys(), ["spook.connectedHome"]);
});

test("an older link does not replace the one for every workspace", async () => {
  const context = windowWith([one, house]);
  await keepLink(context.globalState, one, false, cabin);
  shareLinks(context);
  await setImmediate();
  assert.equal(linkedHome(context.globalState, one, false), cabin);
});

test("an unlinked folder does not get the link of an older workspace", async () => {
  const context = windowWith([one, house]);
  shareLinks(context);
  await setImmediate();
  await keepLink(context.globalState, one, false);

  // Another workspace with the same folder, not opened since the update.
  const { workspaceState } = windowWith([one, house]);
  shareLinks({ ...context, workspaceState });
  await setImmediate();
  assert.ok(!linkedHome(context.globalState, one, false));
});

test("a link that could not move stays with its workspace", async () => {
  const context = windowWith([one, house]);
  context.globalState.update = async () => {
    throw new Error("The disk is full");
  };
  shareLinks(context);
  await setImmediate();
  assert.equal(linkedHome(context.workspaceState, one, false), house);
});
