import assert from "node:assert/strict";
import test from "node:test";

import type { ExtensionContext } from "vscode";

import type { ConnectionHost } from "../../src/connection/host.ts";
import type { Remote } from "../../src/connection/session.ts";
import type { HomeWorkspace } from "../../src/editor/workspace/home-workspace.ts";
import { fakeVscode } from "../fake-vscode.ts";
import { fakeRemote } from "../home.ts";

const { commands } = fakeVscode({});
const { registerHomeTerminal } =
  await import("../../src/connection/home-terminal.ts");

const home = "https://home.example/";
const other = "https://lake.example/";

// A window with the folder of a home, and what a key or a command does in it.
function start(connected?: Remote, back?: Remote) {
  const did: string[] = [];
  commands.executeCommand = (id: string) => did.push(id);
  let run: (from?: { usualKey: boolean }) => unknown = () => {};
  commands.registerCommand = (_: string, command: typeof run) => {
    run = command;
  };

  let current = connected;
  registerHomeTerminal(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      registerTerminal: () => ({ open: async () => did.push("home") }),
    } as unknown as ConnectionHost,
    () => current,
    async () => {
      did.push("waited");
      current = back;
    },
    { home } as HomeWorkspace,
  );
  return {
    did,
    key: () => run({ usualKey: true }),
    command: () => run(),
  };
}

const toggle = "workbench.action.terminal.toggleTerminal";
const remote = fakeRemote({ home, supervisor: true });
const container = fakeRemote({ home, supervisor: false });
const another = fakeRemote({ home: other, supervisor: true });

test("the usual key opens the terminal of the home whose folder this is", async () => {
  for (const [connected, did] of [
    [remote, "home"],
    [container, toggle],
    [another, toggle],
  ] as const) {
    const window = start(connected);
    await window.key();
    assert.deepEqual(window.did, [did]);
  }
});

test("the usual key waits for a home that is coming back, whichever that is", async () => {
  for (const [back, did] of [
    [remote, "home"],
    [container, toggle],
    [another, toggle],
    // The terminal says by itself that it needs a connection.
    [undefined, "home"],
  ] as const) {
    const window = start(undefined, back);
    await window.key();
    assert.deepEqual(window.did, ["waited", did]);
  }
});

test("the command itself is for the home that is connected", async () => {
  for (const connected of [remote, container, another]) {
    const window = start(connected);
    await window.command();
    assert.deepEqual(window.did, ["home"]);
  }
});
