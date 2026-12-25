import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext, Uri } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace = {}, FileSystemError = {};
  export class Uri {
    static from(parts) { return Object.assign(new Uri(), { query: "", fragment: "" }, parts); }
    static parse(value) {
      const url = new URL(value);
      return Uri.from({
        scheme: url.protocol.slice(0, -1),
        authority: decodeURIComponent(url.host),
        path: decodeURIComponent(url.pathname),
      });
    }
    static joinPath(root, ...parts) { return root.with({ path: [root.path, ...parts].join("/") }); }
    with(parts) { return Uri.from({ ...this, ...parts }); }
    // The way VS Code does it: the authority loses its capitals.
    toString() {
      return this.scheme + "://" + encodeURIComponent(this.authority.toLowerCase()) + encodeURI(this.path);
    }
  }
`);
const { workspace, Uri: MockUri } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { configurationHome, configurationRoot, mountedFolder, workspaceLabel } =
  await import("../../../src/editor/workspace/home-workspace.ts");
hooks.deregister();

const house = "https://house.example/";
const cabin = "https://cabin.example/";
const remote = (home: string, name = "Canal House") =>
  ({ home, name }) as Remote;

// This computer: what it remembers outlives a window.
function computer() {
  const stored = new Map<string, unknown>();
  workspace.workspaceFolders = undefined;
  return {
    globalState: {
      get: (key: string, fallback: unknown) => stored.get(key) ?? fallback,
      update: async (key: string, value: unknown) =>
        void stored.set(key, value),
    },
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
