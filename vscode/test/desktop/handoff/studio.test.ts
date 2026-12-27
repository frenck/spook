import assert from "node:assert/strict";
import test, { mock } from "node:test";

import type { ExtensionContext } from "vscode";

import { studioHome } from "../../../src/connection/home.ts";
import type { Remote } from "../../../src/connection/session.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { handoffHome, storageKey, ticket } from "../../handoff.ts";
import { deferred, turns as settle } from "../../wait-for.ts";

type StatusItem = { text: string; visible: boolean };
const items: StatusItem[] = [];
// What the window says when the extension asks it something.
let answers: () => Promise<void>;
test.beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout"] });
  answers = async () => undefined;
});

fakeVscode({
  commands: { executeCommand: () => answers() },
  window: {
    createStatusBarItem() {
      const item: StatusItem = { text: "", visible: false };
      items.push(item);
      return Object.assign(item, {
        show: () => (item.visible = true),
        hide: () => (item.visible = false),
        dispose() {},
      });
    },
  },
});
const { registerStudioHandoff } =
  await import("../../../src/desktop/handoff/studio.ts");

const capabilities = ["editor.handoff", "editor.studio_handoff"];
const porchLights = {
  kind: "automation",
  id: "automation.porch_lights",
  key: storageKey,
};

// A home with a window of Studio Code Server that connected to it.
function studioWindow(home: string = studioHome, can = capabilities) {
  const house = handoffHome("House", {
    capabilities: can,
    respond: () => porchLights,
  });
  Object.assign(house.remote, { home });

  let current: Remote | undefined;
  const opened: string[] = [];
  const update = registerStudioHandoff(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => current,
    async (_remote, ref) => opened.push(ref.id),
    async () => undefined,
    { connect: async () => undefined },
  );
  const status = items.at(-1)!;

  async function connect() {
    current = house.remote;
    update?.(current);
    await settle();
  }
  return { ...house, opened, status, connect };
}

test("each window shows its own code, and opens only what it is sent", async () => {
  const left = studioWindow();
  const right = studioWindow();
  await left.connect();
  await right.connect();
  left.emit({ session: "0a1b2c3d4e5f" });
  right.emit({ session: "ffeeddccbbaa" });

  assert.match(left.status.text, /0a1b2c3d4e5f/);
  assert.match(right.status.text, /ffeeddccbbaa/);
  assert.ok(left.status.visible && right.status.visible);

  right.emit({ ticket });
  await settle();

  assert.deepEqual(left.requests, []);
  assert.deepEqual(left.opened, []);
  assert.deepEqual(right.requests, [
    { type: "spook/editor/redeem", fields: { ticket } },
  ]);
  assert.deepEqual(right.opened, ["automation.porch_lights"]);
});

test("a window that connects later opens what waited for it", async () => {
  const later = studioWindow();
  assert.deepEqual(later.subscriptions, []);

  await later.connect();
  later.emit({ session: "0a1b2c3d4e5f" });
  later.emit({ ticket });
  await settle();

  assert.deepEqual(later.opened, ["automation.porch_lights"]);
});

test("another home is not listened to, whatever it can do", async () => {
  const away = studioWindow("https://cabin.example/", [
    ...capabilities,
    "editor.web_handoff",
  ]);

  await away.connect();

  assert.deepEqual(away.subscriptions, []);
  assert.equal(away.status.visible, false);
});

test("an older Spook is not asked for what it does not have", async () => {
  const older = studioWindow(studioHome, [
    "editor.handoff",
    "editor.web_handoff",
  ]);

  await older.connect();

  assert.deepEqual(older.subscriptions, []);
});

test("a window that a person left takes nothing until it is back", async () => {
  const left = studioWindow();
  await left.connect();
  left.emit({ session: "0a1b2c3d4e5f" });
  const back = deferred<void>();
  answers = () => back.promise;

  mock.timers.tick(3000);
  assert.equal(left.status.visible, true);
  mock.timers.tick(4000);
  await settle();

  assert.equal(left.state.unsubscribed, 1);
  assert.equal(left.status.visible, false);

  back.resolve();
  await settle();

  assert.equal(left.subscriptions.length, 2);
});

test("a window that fails to answer once is asked again", async () => {
  const open = studioWindow();
  await open.connect();
  answers = () => Promise.reject(new Error("No window"));

  mock.timers.tick(3000);
  await settle();
  assert.equal(open.state.unsubscribed, 1);

  answers = async () => undefined;
  mock.timers.tick(3000);
  await settle();

  assert.equal(open.subscriptions.length, 2);
});

test("a window that answers keeps its code", async () => {
  const open = studioWindow();
  await open.connect();
  open.emit({ session: "0a1b2c3d4e5f" });

  for (let turn = 0; turn < 5; turn++) {
    mock.timers.tick(3000);
    await settle();
  }

  assert.equal(open.subscriptions.length, 1);
  assert.equal(open.status.visible, true);
});
