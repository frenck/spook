import assert from "node:assert/strict";
import test from "node:test";
import { studioHome } from "../../../src/connection/home.ts";
import type { Remote } from "../../../src/connection/session.ts";
import { fakeHome } from "./home.ts";
import {
  configurationHome,
  mock,
  openConfigurationFolder,
  openWindow,
  settle,
} from "./vscode.ts";

function start(server = fakeHome(), options: { mounted?: boolean } = {}) {
  const view = openWindow(server, { mounted: false, ...options });
  mock.env.uiKind = mock.UIKind.Desktop;
  const done = (id: string) =>
    view.state.commands.filter(([name]: string[]) => name === id);
  return {
    view,
    open: ({ drafts = false, remote = view.remote } = {}) =>
      openConfigurationFolder(
        view.context,
        remote,
        () => remote,
        async () => drafts,
      ),
    opened: () => done("vscode.openFolder"),
    revealed: () => done("revealInExplorer"),
    added: () => view.state.added,
  };
}

test("an empty window becomes the window of the folder, without a question", async () => {
  const h = start();
  await h.open();
  const [[, root, options]] = h.opened();
  assert.equal(root.path, "/Canal House");
  assert.deepEqual(options, { forceReuseWindow: true });
  assert.deepEqual(h.view.messages(), []);
});

test("next to another folder it is added, under the name of the home", async () => {
  const h = start();
  const project = { name: "project", uri: mock.Uri.parse("file:///project") };
  h.view.workspace.workspaceFolders = [project];
  await h.open();
  assert.deepEqual(
    h.added().map(({ name }: { name: string }) => name),
    ["Canal House"],
  );
  assert.deepEqual(h.opened(), []);
});

test("a folder that is open already is shown, and not added twice", async () => {
  const h = start(fakeHome(), { mounted: true });
  await h.open();
  assert.equal(h.revealed().length, 1);
  assert.deepEqual([...h.added(), ...h.opened()], []);
});

test("what is open in this window is asked about first", async () => {
  for (const choice of ["Open in New Window", "Open Here", undefined]) {
    const h = start();
    h.view.state.answer = (_: string, [, ...buttons]: any[]) =>
      buttons.find(({ title }) => title === choice);
    await h.open({ drafts: true });
    assert.match(h.view.state.messages[0].rest[0].detail, /local drafts/);
    assert.deepEqual(
      h.opened().map(([, , options]: unknown[]) => options),
      {
        "Open in New Window": [{ forceNewWindow: true }],
        "Open Here": [{ forceReuseWindow: true }],
        none: [],
      }[choice ?? "none"],
    );
  }
});

test("a browser says that somebody signs in once more", async () => {
  const h = start();
  mock.env.uiKind = mock.UIKind.Web;
  h.view.state.answer = (_: string, [, here]: unknown[]) => here;
  await h.open();
  mock.env.uiKind = mock.UIKind.Desktop;
  const [{ rest }] = h.view.state.messages;
  assert.match(rest[0].detail, /sign in to Canal House once more/);
  assert.equal(rest.length, 2);
  assert.equal(h.opened().length, 1);
});

test("a window without trust, and a home that says no, open nothing", async () => {
  const untrusted = start();
  untrusted.view.workspace.isTrusted = false;
  await untrusted.open();
  assert.match(untrusted.view.messages()[0], /Trust this workspace/);
  assert.deepEqual(untrusted.opened(), []);
  assert.equal(untrusted.view.state.commands.at(-1)[0], "setContext");

  const server = fakeHome();
  server.answers.list = () => ({
    folders: [{ path: "", refused: "storage" }],
  });
  const refused = start(server);
  await refused.open();
  assert.match(refused.view.messages()[0], /could not read or write its disk/);
  assert.deepEqual(refused.opened(), []);
});

test("Studio Code Server has the folder itself, so nothing opens", async () => {
  const h = start();
  await h.open({ remote: { ...h.view.remote, home: studioHome } as Remote });
  assert.deepEqual([...h.opened(), ...h.added()], []);
});

test("a folder in the window that nobody knew the home of starts over with it", async () => {
  const { view, open, revealed } = start(fakeHome(), { mounted: true });
  await settle();
  // As if another computer made this window.
  view.bound.delete("spook.workspaceRoots");
  await assert.rejects(view.provider.readDirectory(view.root), /does not know/);

  await open();
  const reloads = view.state.commands.filter(
    ([id]: string[]) => id === "workbench.action.reloadWindow",
  );
  assert.equal(reloads.length, 1);
  assert.ok((await view.provider.readDirectory(view.root)).length);

  await open();
  assert.equal(revealed().length, 1);
});

test("VS Code knows whose folder it is before it looks at it", async () => {
  for (const folders of [
    [],
    [{ name: "project", uri: mock.Uri.parse("file:///project") }],
  ]) {
    const h = start();
    const key = "spook.workspaceRoots";
    h.view.workspace.workspaceFolders = folders;

    await settle();
    // An older write comes back, and takes the place of this one.
    h.view.bound.delete(key);
    const { globalState } = h.view.context;
    const { update } = globalState;
    let lost = 0;
    globalState.update = async (name: string, value: unknown) => {
      const before = h.view.bound.get(name);
      await update(name, value);
      if (name !== key || lost++ >= 2) return;
      await Promise.resolve();
      h.view.bound.set(name, before);
    };

    await h.open();
    const root = folders.length ? h.added()[0].uri : h.opened()[0][1];
    assert.equal(
      configurationHome(h.view.context, root)?.home,
      h.view.remote.home,
    );
  }
});

test("a folder VS Code cannot remember is not opened", async () => {
  const h = start();
  await settle();
  h.view.bound.delete("spook.workspaceRoots");
  h.view.context.globalState.update = async () => {};
  await h.open();
  assert.match(h.view.messages()[0], /Could not open the configuration folder/);
  assert.deepEqual([...h.opened(), ...h.added()], []);
});
