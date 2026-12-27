import assert from "node:assert/strict";
import test from "node:test";

import { studioHome } from "../../../src/connection/home.ts";
import type { Remote } from "../../../src/connection/session.ts";
import { fakeHome } from "./home.ts";
import { firstFolder, openWindow, settle, vscode } from "./vscode.ts";

function start(server = fakeHome()) {
  const view = openWindow(server, { mounted: false });
  vscode.env.uiKind = vscode.UIKind.Desktop;
  const remote: Remote = {
    ...view.remote,
    client: {
      ...view.remote.client,
      result: { ...view.remote.client.result, capabilities: ["editor.folder"] },
    },
  };
  const nextWindow = () =>
    firstFolder(
      view.context,
      () => remote,
      async () => false,
    );
  return {
    view,
    remote,
    nextWindow,
    open: (to = remote) => nextWindow().open(to),
    opened: () =>
      view.state.commands.filter(
        ([name]: string[]) => name === "vscode.openFolder",
      ).length,
  };
}

test("connecting without a folder open opens the one of the home, without a question", async () => {
  const h = start();
  assert.equal(await h.open(), true);
  assert.equal(h.opened(), 1);
  assert.deepEqual(h.view.messages(), []);
});

test("a window with a folder, without trust or in a browser stays as it is", async () => {
  const project = { name: "project", uri: vscode.Uri.parse("file:///project") };
  const windows = [
    (h: ReturnType<typeof start>) => {
      h.view.workspace.workspaceFolders = [project];
    },
    (h: ReturnType<typeof start>) => {
      h.view.workspace.isTrusted = false;
    },
    () => {
      vscode.env.uiKind = vscode.UIKind.Web;
    },
  ];
  for (const change of windows) {
    const h = start();
    change(h);
    assert.equal(await h.open(), false);
    vscode.env.uiKind = vscode.UIKind.Desktop;
    assert.deepEqual([h.opened(), h.view.state.added.length], [0, 0]);
    assert.deepEqual(h.view.messages(), []);
  }
});

test("a home without the folder, and Studio Code Server, open nothing", async () => {
  const h = start();
  const { client } = h.remote;
  const older = { ...client, result: { ...client.result, capabilities: [] } };
  assert.equal(await h.open({ ...h.remote, client: older }), false);
  assert.equal(await h.open({ ...h.remote, home: studioHome }), false);
  assert.equal(h.opened(), 0);
  assert.deepEqual(h.view.messages(), []);
});

test("the window that starts over goes on once, for this home only", async () => {
  const h = start();
  await h.open();
  await settle();
  const next = h.nextWindow();
  assert.equal(await next.goOn({ ...h.remote, home: "https://other/" }), false);
  assert.equal(await next.goOn(h.remote), true);
  assert.equal(await next.goOn(h.remote), false);
});

test("nothing is left to go on with when the folder did not open", async () => {
  const server = fakeHome();
  server.answers.list = () => ({
    folders: [{ path: "", refused: "storage" }],
  });
  const h = start(server);
  assert.equal(await h.open(), false);
  assert.match(h.view.messages()[0], /could not read or write its disk/);
  assert.equal(await h.nextWindow().goOn(h.remote), false);
});
