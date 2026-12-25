import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Away } from "../../../src/connection/away.ts";
import type { Remote } from "../../../src/connection/session.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={},window={},env={},ProgressLocation={};
`);
const { commands, window } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { offlineSaves } = await import("../../../src/editor/drafts/offline.ts");
hooks.deregister();

const home = "https://home.example/";
const draft = { home, snapshot: {} } as Draft;

function fixture(away?: Partial<Away>) {
  const calls: string[] = [];
  let remote: Remote | undefined;
  window.setStatusBarMessage = (message: string) => calls.push(message);
  window.showErrorMessage = () => assert.fail("Being offline is no error");
  commands.executeCommand = async (name: string) => void calls.push(name);
  const offline = offlineSaves(
    () => remote,
    () => away as Away | undefined,
    async (address) => void calls.push("connect " + address),
  );
  return { offline, calls, connect: () => (remote = { home } as Remote) };
}

test("the status bar says that the draft is kept, with the name of the home", () => {
  for (const [away, name] of [
    [{ home, name: "My Home" }, "My Home"],
    [{ home: "https://other.example/", name: "Other" }, "home.example"],
    [undefined, "home.example"],
  ] as const) {
    const { offline, calls } = fixture(away);
    offline.kept(draft);
    assert.deepEqual(calls, [`Kept as a draft. ${name} is not connected.`]);
  }
});

test("the Save button offers Connect, and only connects when somebody selects it", async () => {
  for (const [away, chosen, expected] of [
    [{ home, name: "My Home" }, true, ["spook.tryAgain"]],
    [undefined, true, ["connect " + home]],
    [undefined, false, []],
  ] as const) {
    const { offline, calls } = fixture(away);
    window.showInformationMessage = async (
      message: string,
      action: { title: string },
    ) => {
      assert.match(message, /^Kept as a draft\. .* is not connected\.$/);
      assert.equal(action.title, "Connect");
      return chosen ? action : undefined;
    };
    await offline.offer(draft);
    assert.deepEqual(calls, expected);
  }
});

test("there is nothing to offer while connected or without edits", async () => {
  window.showInformationMessage = () => assert.fail("Nothing to say");
  const connected = fixture();
  connected.connect();
  await connected.offline.offer(draft);
  await fixture().offline.offer({ home } as Draft);
});
