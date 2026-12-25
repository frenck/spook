import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { TextDocument } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const window={messages:[],showInformationMessage(message){this.messages.push(message)}};
export const commands={
  registerCommand(id,run){this.id=id;this.run=run},
  executeCommand(...args){this.executed=args},
};
export const languages={registerReferenceProvider(selector,provider){this.provider=provider}};
export const FileType={File:1,Directory:2}, FileSystemError=Error;
export const workspace={};
export class Uri{
  constructor(path){this.path=path;this.scheme="file"}
  static joinPath(root,...parts){return new Uri([root.path,...parts].join("/"))}
  toString(){return "file:"+this.path}
}
export class Range{constructor(...args){this.values=args}}
export class Location{constructor(uri,range){this.path=uri.path;this.range=range.values}}
`);
const { window, commands, languages, workspace, Uri } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { registerIncludingFiles, registerIncludeReferences } =
  await import("../../../../src/editor/configuration/parents/references.ts");
const { configurationProjects } =
  await import("../../../../src/editor/configuration/workspace.ts");
hooks.deregister();

function fixture() {
  const folder = { uri: new Uri("/home") };
  const files = new Map([
    [
      "/home/configuration.yaml",
      "homeassistant:\r\n  packages: !include_dir_named packages\r\n",
    ],
    ["/home/packages/day.yaml", "stale: true"],
    ["/home/packages/sub/night.yaml", "lights: !include ../../lights.yaml"],
    ["/home/lights.yaml", "- platform: demo"],
    ["/home/unreachable.yaml", "add: !include lights.yaml"],
    ["/other/configuration.yaml", "add: !include lights.yaml"],
  ]);
  const reads: string[] = [];
  workspace.isTrusted = true;
  workspace.getWorkspaceFolder = () => folder;
  workspace.fs = {
    async stat() {
      return { type: 1, size: 100 };
    },
    async readFile(uri: { path: string }) {
      reads.push(uri.path);
      return new TextEncoder().encode(files.get(uri.path));
    },
    async readDirectory(uri: { path: string }) {
      const entries = new Map<string, number>();
      for (const path of files.keys()) {
        if (!path.startsWith(uri.path + "/")) continue;
        const [name, child] = path.slice(uri.path.length + 1).split("/");
        entries.set(name, child ? 2 : 1);
      }
      return [...entries];
    },
  };
  function doc(path: string, text = files.get(path)) {
    return {
      uri: new Uri(path),
      getText: () => text,
      version: 1,
      offsetAt: (pos: number) => pos,
    } as unknown as TextDocument;
  }
  const dirty = doc(
    "/home/packages/day.yaml",
    "lamp: !include '../lights.yaml'\nother: !include ../lights.yaml\n",
  );
  workspace.textDocuments = [dirty];
  commands.executed = undefined;
  const projects = configurationProjects();
  registerIncludingFiles(projects);
  const root = doc("/home/configuration.yaml");
  registerIncludeReferences({ selector: "yaml", source: projects.get });
  function references(
    document: TextDocument,
    needle: string,
    token = { isCancellationRequested: false },
  ) {
    return languages.provider.provideReferences(
      document,
      document.getText().indexOf(needle),
      { includeDeclaration: false },
      token,
    );
  }
  return { root, dirty, doc, reads, files, projects, references };
}

type Hit = { path: string; range: number[] };
test("show direct and nested parents from the current project, using dirty text and one location per path occurrence", async () => {
  const { doc, reads, references, dirty, root } = fixture();
  const leaf = doc("/home/lights.yaml");
  window.activeTextEditor = { document: leaf, selection: { active: 3 } };
  assert.equal(commands.id, "spook.showIncludeReferences");
  await commands.run();
  const [id, uri, position, locations] = commands.executed;
  assert.equal(id, "editor.action.showReferences");
  assert.equal(uri, leaf.uri);
  assert.equal(position, 3);
  assert.deepEqual(
    locations.map(({ path, range }: Hit) => [path, range]),
    [
      ["/home/packages/day.yaml", [0, 15, 0, 31]],
      ["/home/packages/day.yaml", [1, 16, 1, 30]],
      ["/home/packages/sub/night.yaml", [0, 17, 0, 34]],
      ["/home/configuration.yaml", [1, 31, 1, 39]],
    ],
  );
  const before = reads.slice();
  assert.deepEqual(await references(dirty, "lights.yaml"), locations);
  assert.deepEqual(await references(root, "packages\r"), [locations.at(-1)]);
  assert.deepEqual(reads, before);
  assert.deepEqual(reads.sort(), [
    "/home/configuration.yaml",
    "/home/lights.yaml",
    "/home/packages/sub/night.yaml",
  ]);
});

test("cycles terminate, distinct includes of the same file remain visible and private paths stay outside the graph", async () => {
  const { doc, files, references } = fixture();
  files.set(
    "/home/configuration.yaml",
    "one: !include lights.yaml\ntwo: !include ./lights.yaml\nsecret: !include secrets.yaml\nexternal: !include ../other/configuration.yaml",
  );
  files.set("/home/lights.yaml", "loop: !include configuration.yaml");
  const root = doc("/home/configuration.yaml");
  assert.equal((await references(root, "lights.yaml")).length, 3);
  for (const needle of ["secrets.yaml", "../other", "one:"])
    assert.equal(await references(root, needle), undefined);
});

test("drop cancelled, untrusted or stale requests", async () => {
  const { root, projects, references, reads } = fixture();
  assert.equal(
    await references(root, "packages\r", { isCancellationRequested: true }),
    undefined,
  );
  assert.deepEqual(reads, []);
  workspace.isTrusted = false;
  assert.equal(await references(root, "packages\r"), undefined);
  workspace.isTrusted = true;
  // Another file changing does not make the request itself stale.
  const overtaken = references(root, "packages\r");
  projects.invalidate();
  assert.equal((await overtaken)?.length, 1);

  const pending = references(root, "packages\r");
  projects.invalidate();
  workspace.isTrusted = false;
  assert.equal(await pending, undefined);
  workspace.isTrusted = true;
  window.activeTextEditor = { document: root, selection: { active: 1 } };
  const command = commands.run();
  window.activeTextEditor = undefined;
  await command;
  assert.equal(commands.executed, undefined);
});
