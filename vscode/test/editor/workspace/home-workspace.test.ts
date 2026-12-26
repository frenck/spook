import assert from "node:assert/strict";
import test from "node:test";

import type { ExtensionContext, Uri } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { fakeMemento } from "../../storage.ts";

const { workspace, Uri: MockUri } = fakeVscode();

const {
  configurationHome,
  configurationRoot,
  joinFolders,
  mountedFolder,
  mountedHome,
  workspaceHome,
  workspaceLabel,
} = await import("../../../src/editor/workspace/home-workspace.ts");

const house = "https://house.example/";
const cabin = "https://cabin.example/";
const remote = (home: string, name = "Canal House") =>
  ({ home, name }) as Remote;

// This computer: what it remembers outlives a window.
function computer() {
  workspace.workspaceFolders = undefined;
  return {
    globalState: fakeMemento(),
  } as unknown as ExtensionContext;
}

const inside = (root: Uri, path: string): Uri => MockUri.joinPath(root, path);

test("the folder of a home has its name, and the same address every time", () => {
  const context = computer();
  const root = configurationRoot(context, remote(house));
  assert.equal(root.scheme, "spook-config");
  assert.equal(root.authority, "Canal House");
  assert.equal(root.path, "/Canal House");
  assert.equal(
    configurationRoot(context, remote(house)).toString(),
    root.toString(),
  );
});

test("two homes with one name never share an address", () => {
  const context = computer();
  const first = configurationRoot(context, remote(house));
  const second = configurationRoot(context, remote(cabin));
  assert.equal(second.path, "/Canal House 2");
  assert.equal(configurationHome(context, first)?.home, house);
  assert.equal(configurationHome(context, second)?.home, cabin);

  // The first address is the beginning of the second.
  const file = inside(second, "packages/hall.yaml");
  assert.equal(configurationHome(context, file)?.home, cabin);
  assert.equal(
    configurationHome(context, first.with({ path: "/Canal House 3/a.yaml" })),
    undefined,
  );
});

test("an address without capitals, like after a restart, gets its name back", () => {
  const context = computer();
  const root = configurationRoot(context, remote(house));
  const restarted = root.with({ authority: "canal house" });
  const place = configurationHome(context, inside(restarted, "www"));
  assert.equal(place?.home, house);
  assert.equal(place?.root.authority, "Canal House");
});

test("an address from somewhere else never picks a home", () => {
  const context = computer();
  const root = configurationRoot(context, remote(house));
  for (const uri of [
    MockUri.from({ ...root, authority: "Somewhere Else" }),
    MockUri.from({ ...root, scheme: "file" }),
    MockUri.from({ ...root, query: "home=" + cabin }),
    MockUri.from({ ...root, fragment: "x" }),
  ])
    assert.equal(configurationHome(context, uri), undefined);
  assert.equal(configurationHome(computer(), root), undefined);
});

test("a window with only the configuration folder of a home is for that home", (t) => {
  const context = computer();
  const root = configurationRoot(context, remote(house));
  t.after(() => {
    delete workspace.workspaceFile;
    workspace.workspaceFolders = undefined;
  });
  assert.equal(workspaceHome(context), undefined);
  workspace.workspaceFolders = [{ uri: root }];
  assert.deepEqual(workspaceHome(context), { root, home: house });

  workspace.workspaceFolders = [{ uri: inside(root, "packages") }];
  assert.equal(workspaceHome(context), undefined);
  workspace.workspaceFolders = [{ uri: root }, { uri: root }];
  assert.equal(workspaceHome(context), undefined);
  workspace.workspaceFolders = [{ uri: root }];
  workspace.workspaceFile = root;
  assert.equal(workspaceHome(context), undefined);

  // The window got the folder after it had something open.
  workspace.workspaceFile = MockUri.parse(
    "untitled:/1/Untitled.code-workspace",
  );
  assert.deepEqual(workspaceHome(context), { root, home: house });
});

test("the folder of drafts from an early version never picks a home", async (t) => {
  const context = computer();
  const root = MockUri.from({
    scheme: "spook",
    authority: "Canal House",
    path: "/house.example",
  });
  const entry = { home: house, uri: root.toString(), label: "Canal House" };
  const { globalState } = context;
  await globalState.update("spook.workspaceRoots", [entry]);
  workspace.workspaceFolders = [{ uri: root }];
  t.after(() => (workspace.workspaceFolders = undefined));

  assert.equal(workspaceHome(context), undefined);
  assert.equal(mountedHome(context), undefined);
  assert.equal(mountedFolder(context, house), undefined);
  assert.equal(configurationHome(context, root), undefined);

  // What is known of it stays, next to the configuration folder.
  const added = configurationRoot(context, remote(house));
  assert.equal(added.scheme, "spook-config");
  await joinFolders(context, house, cabin);
  assert.deepEqual(globalState.get<object[]>("spook.workspaceRoots")?.at(-1), {
    ...entry,
    home: cabin,
  });
});

test("a home that got another name keeps the folder that is open", () => {
  const context = computer();
  const root = configurationRoot(context, remote(house));
  assert.equal(mountedFolder(context, house), undefined);
  workspace.workspaceFolders = [
    { name: "project", uri: MockUri.from({ ...root, scheme: "file" }) },
    { name: "Canal House", uri: root },
  ];
  assert.equal(mountedFolder(context, house)?.name, "Canal House");
  assert.equal(mountedFolder(context, cabin), undefined);
  assert.equal(
    configurationRoot(context, remote(house, "Summer House")).toString(),
    root.toString(),
  );

  workspace.workspaceFolders = undefined;
  const renamed = configurationRoot(context, remote(house, "Summer House"));
  assert.equal(renamed.authority, "Summer House");
  // The old address still means this home.
  assert.equal(configurationHome(context, root)?.home, house);
});

test("the name of a home is safe to show and to put in an address", () => {
  assert.equal(workspaceLabel("  Canal  House  "), "Canal House");
  assert.equal(workspaceLabel("Étage / Süd"), "Étage Süd");
  assert.equal(workspaceLabel("://@#?"), "Home Assistant");
  assert.equal(workspaceLabel("$(alert) Home\u202e"), "alert Home");
});
