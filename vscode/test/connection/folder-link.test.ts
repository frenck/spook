import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import type { ExtensionContext } from "vscode";

import {
  keepLink,
  linkedHome,
  shareLinks,
} from "../../src/connection/folder-link.ts";
import { fakeMemento } from "../storage.ts";

const [house, cabin] = ["https://house.example/", "https://cabin.example/"];
const [one, two] = ["file:///h%3A/", "file:///config"];

function windowWith(links: Record<string, string>) {
  const values = Object.entries(links).map(([uri, home]): [string, string] => [
    "spook.configurationHome:" + uri,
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
  const context = windowWith({ [one]: house, [two]: cabin });
  shareLinks(context);
  assert.equal(linkedHome(context.globalState, one), house);
  assert.equal(linkedHome(context.globalState, two), cabin);

  await setImmediate();
  assert.deepEqual(context.workspaceState.keys(), ["spook.connectedHome"]);
});

test("an older link does not replace the one for every workspace", async () => {
  const context = windowWith({ [one]: house });
  await keepLink(context.globalState, one, cabin);
  shareLinks(context);
  await setImmediate();
  assert.equal(linkedHome(context.globalState, one), cabin);
});

test("an unlinked folder does not get the link of an older workspace", async () => {
  const context = windowWith({ [one]: house });
  shareLinks(context);
  await setImmediate();
  await keepLink(context.globalState, one);

  // Another workspace with the same folder, not opened since the update.
  const { workspaceState } = windowWith({ [one]: house });
  shareLinks({ ...context, workspaceState });
  await setImmediate();
  assert.ok(!linkedHome(context.globalState, one));
});

test("a link that could not move stays with its workspace", async () => {
  const context = windowWith({ [one]: house });
  context.globalState.update = async () => {
    throw new Error("The disk is full");
  };
  shareLinks(context);
  await setImmediate();
  assert.equal(linkedHome(context.workspaceState, one), house);
});
