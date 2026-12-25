import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import type { Uri } from "vscode";

import { knowSavedHomes } from "../../../src/connection/home-name.ts";
import { fakeHome } from "./home.ts";
import {
  configurationRoot,
  openConfigurationFolder,
  openWindow,
  vscode,
} from "./vscode.ts";

const home = "https://example.test/";
const other = "https://other.test/";

beforeEach(() => knowSavedHomes([]));

type Folder = { uri: Uri; name: string; index?: number };

// A window with a project and the folder of the home, in a workspace file.
async function start({ workspaceFile = true, refuses = false } = {}) {
  const view = openWindow(fakeHome(), { mounted: false });
  const { workspace, state } = view;
  let folders: Folder[] = [
    { name: "project", uri: vscode.Uri.parse("file:///project") },
  ];
  const place = () =>
    (workspace.workspaceFolders = folders.map((folder, index) => ({
      ...folder,
      index,
    })));
  place();
  workspace.workspaceFile = workspaceFile ? "file:///my.code-workspace" : "";
  const answers = { refuses };
  const updates: unknown[][] = [];
  const original = workspace.updateWorkspaceFolders;
  workspace.updateWorkspaceFolders = (
    at: number,
    gone: number,
    ...added: Folder[]
  ) => {
    updates.push([at, gone, ...added.map(({ name }) => name)]);
    if (answers.refuses) return false;
    folders = [...folders];
    folders.splice(at, gone, ...added);
    place();
    for (const listen of state.handlers.folders ?? []) listen({});
    return true;
  };
  await openConfigurationFolder(
    view.context,
    view.remote,
    () => view.remote,
    async () => false,
  );
  updates.length = 0;
  return {
    view,
    updates,
    answers,
    names: () => folders.map(({ name }) => name),
    root: () => folders[1].uri.toString(),
    call(name: string) {
      folders[1] = { ...folders[1], name };
      place();
    },
    done() {
      workspace.updateWorkspaceFolders = original;
      for (const each of view.context.subscriptions) each.dispose();
    },
  };
}

test("the folder in the Explorer follows the name, and keeps its address", async (t) => {
  const h = await start();
  t.after(h.done);
  const root = h.root();
  assert.deepEqual(h.names(), ["project", "Canal House"]);

  knowSavedHomes([{ home, name: "Canal House", chosenName: "Cabin" }]);
  assert.deepEqual(h.names(), ["project", "Cabin"]);
  assert.deepEqual(h.updates, [[1, 1, "Cabin"]]);

  // The first name again, and then a second home that has it as well.
  knowSavedHomes([{ home, name: "Canal House" }]);
  knowSavedHomes([
    { home, name: "Canal House" },
    { home: other, name: "Canal House" },
  ]);
  assert.deepEqual(h.names(), ["project", "Canal House (example.test)"]);
  assert.equal(h.root(), root);

  // The open files are still those of the folder.
  assert.equal(
    configurationRoot(h.view.context, h.view.remote).toString(),
    root,
  );
});

test("a name somebody gave the folder in the workspace stays", async (t) => {
  const h = await start();
  t.after(h.done);
  h.call("Config at home");
  knowSavedHomes([{ home, name: "Canal House", chosenName: "Cabin" }]);
  assert.deepEqual(h.names(), ["project", "Config at home"]);
  assert.deepEqual(h.updates, []);
});

test("without a workspace file, another name would open another window", async (t) => {
  const h = await start({ workspaceFile: false });
  t.after(h.done);
  knowSavedHomes([{ home, name: "Canal House", chosenName: "Cabin" }]);
  assert.deepEqual(h.updates, []);
});

test("VS Code busy with its folders gets the name after that, and once", async (t) => {
  const h = await start();
  t.after(h.done);
  h.answers.refuses = true;
  knowSavedHomes([{ home, name: "Canal House", chosenName: "Cabin" }]);
  assert.deepEqual(h.names(), ["project", "Canal House"]);
  h.answers.refuses = false;
  for (const listen of h.view.state.handlers.folders) listen({});
  assert.deepEqual(h.names(), ["project", "Cabin"]);
  assert.equal(h.updates.length, 2);

  // Somebody who changes it by hand after that is not corrected.
  h.call("Canal House");
  for (const listen of h.view.state.handlers.folders) listen({});
  assert.deepEqual(h.names(), ["project", "Canal House"]);
});

test("the folder of a second home with the same name says which one it is", () => {
  const { context } = openWindow(fakeHome(), { mounted: false });
  knowSavedHomes([
    { home, name: "Canal House" },
    { home: other, name: "Canal House" },
  ]);
  const second = fakeHome(undefined, { home: other }).connect();
  assert.equal(
    configurationRoot(context, second).path,
    "/Canal House (other.test)",
  );
});

test("the reason why a file is closed for now has the name of today", () => {
  const view = openWindow(fakeHome());
  view.disconnect("unanswered");
  assert.equal(view.state.notice.title, "Waiting for Canal House");
  knowSavedHomes([{ home, name: "Canal House", chosenName: "Cabin" }]);
  assert.equal(view.state.notice.title, "Waiting for Cabin");
});
