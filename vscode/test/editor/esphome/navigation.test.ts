import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { beforeEach } from "node:test";
import type { WorkspaceFolder } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";

// A small in-memory VS Code. The real firmware lookup runs on top of it, so
// every file the navigation touches goes through `workspace.fs` here.
const lampDevice = "a".repeat(32);
const porchDevice = "b".repeat(32);
const garageDevice = "c".repeat(32);
const unknownDevice = "d".repeat(32);
const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 };
  export class FileSystemError extends Error {
    constructor(message, code) { super(message); this.code = code; }
  }
  function make(scheme, authority, path) {
    const text = scheme + "://" + authority + path;
    return { scheme, authority, path, query: "", fragment: "", fsPath: path,
      toString: () => text, toJSON: () => text };
  }
  export const Uri = {
    from: ({ scheme, authority = "", path }) => make(scheme, authority, path),
    joinPath: (uri, ...parts) =>
      make(uri.scheme, uri.authority, [uri.path, ...parts].join("/")),
  };
  export const workspace = { fs: {}, textDocuments: [] };
  export const window = {};
  export const commands = {};
`);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const vscode = await import(api);
const { firmwareNavigation } =
  await import("../../../src/editor/esphome/navigation.ts");
hooks.deregister();

const { workspace, window, Uri, FileType, FileSystemError } = vscode;

type FakeUri = ReturnType<typeof Uri.from>;
type Request = { type: string; fields?: unknown };

const capability = "editor.esphome";
const nodesRequest = "spook/editor/esphome_nodes";

const lamp = "esphome:\n  name: lamp\n";
const porch = "esphome:\n  name: porch\n";

function folder(name: string, scheme = "file") {
  return {
    name,
    index: 0,
    uri: Uri.from({ scheme, path: "/" + name }),
  } as unknown as WorkspaceFolder;
}

// Everything the navigation did that a person would notice, or that reached
// the disk or the home.
let files: Map<string, string>;
let fsCalls: string[];
let shown: string[];
let messages: string[];
let diagrams: { remote: Remote; id: string; name: string }[];
let linkedNames: Set<string>;
let active: Remote | undefined;
let onRequest: (() => void) | undefined;
let onStat: ((uri: FakeUri) => void) | undefined;

function key(uri: FakeUri) {
  return uri.scheme + ":" + uri.path;
}

function missing(uri: FakeUri) {
  return new FileSystemError(uri.toString(), "FileNotFound");
}

function children(uri: FakeUri) {
  const prefix = key(uri) + "/";
  const found = new Map<string, number>();
  for (const path of files.keys()) {
    if (!path.startsWith(prefix)) continue;
    const [part, ...rest] = path.slice(prefix.length).split("/");
    found.set(part, rest.length ? FileType.Directory : FileType.File);
  }
  return found;
}

beforeEach(() => {
  files = new Map([
    ["file:/house/esphome/lamp.yaml", lamp],
    ["file:/house/esphome/porch.yaml", porch],
    ["file:/house/esphome/secrets.yaml", "esphome:\n  name: lamp\n"],
    ["file:/house/configuration.yaml", "homeassistant:\n"],
    // An unrelated checkout of the same firmware must never count.
    ["file:/other/esphome/lamp.yaml", lamp],
    ["spook:/mounted/esphome/lamp.yaml", lamp],
  ]);
  fsCalls = [];
  shown = [];
  messages = [];
  diagrams = [];
  linkedNames = new Set(["house", "mounted"]);
  onRequest = undefined;
  onStat = undefined;

  workspace.isTrusted = true;
  workspace.workspaceFolders = [
    folder("house"),
    folder("other"),
    folder("mounted", "spook"),
  ];
  workspace.textDocuments = [];
  workspace.getWorkspaceFolder = (uri: FakeUri) =>
    workspace.workspaceFolders.find(
      ({ uri: root }: WorkspaceFolder) =>
        root.scheme === uri.scheme && uri.path.startsWith(root.path + "/"),
    );
  workspace.fs = {
    async stat(uri: FakeUri) {
      fsCalls.push("stat " + key(uri));
      onStat?.(uri);
      const text = files.get(key(uri));
      if (text !== undefined)
        return { type: FileType.File, size: text.length, ctime: 0, mtime: 0 };
      if (children(uri).size)
        return { type: FileType.Directory, size: 0, ctime: 0, mtime: 0 };
      throw missing(uri);
    },
    async readDirectory(uri: FakeUri) {
      fsCalls.push("readDirectory " + key(uri));
      const found = children(uri);
      if (!found.size) throw missing(uri);
      return [...found];
    },
    async readFile(uri: FakeUri) {
      fsCalls.push("readFile " + key(uri));
      const text = files.get(key(uri));
      if (text === undefined) throw missing(uri);
      return new TextEncoder().encode(text);
    },
  };
  workspace.openTextDocument = async (uri: FakeUri) => ({
    uri,
    isClosed: false,
    getText: () => files.get(key(uri)) ?? "",
  });

  const message = async (text: string) => {
    messages.push(String(text));
  };
  window.activeTextEditor = undefined;
  window.showInformationMessage = message;
  window.showWarningMessage = message;
  window.showErrorMessage = message;
  window.showQuickPick = async () => undefined;
  window.showTextDocument = async (target: { uri?: FakeUri } | FakeUri) => {
    // VS Code takes a document or a URI. Either way, record what opened.
    const uri = "uri" in target && target.uri ? target.uri : target;
    shown.push(String(uri));
    return { document: target };
  };
});

function remote(
  nodes: unknown = { [lampDevice]: "lamp", [porchDevice]: "porch" },
  capabilities = [capability],
) {
  const requests: Request[] = [];
  const home = {
    home: "house",
    name: "House",
    requests,
    client: {
      result: { capabilities },
      async request(type: string, fields?: unknown) {
        requests.push({ type, fields });
        onRequest?.();
        return typeof nodes === "function" ? nodes() : { nodes };
      },
    },
  };
  return home as unknown as Remote & { requests: Request[] };
}

function navigation() {
  return firmwareNavigation(
    () => active,
    (root: WorkspaceFolder) => linkedNames.has(root.name),
    async (target: Remote, id: string, name: string) => {
      diagrams.push({ remote: target, id, name });
    },
  );
}

function edit(path: string, scheme = "file") {
  const uri = Uri.from({ scheme, path });
  const document = {
    uri,
    isClosed: false,
    isUntitled: false,
    positionAt: (offset: number) =>
      Math.min(offset, files.get(key(uri))?.length ?? 0),
    offsetAt: (position: number) => position,
    languageId: "yaml",
    getText: () => files.get(key(uri)) ?? "",
  };
  workspace.textDocuments = [document];
  window.activeTextEditor = { document };
}

test("open the one linked firmware file for a device", async () => {
  const home = remote();
  active = home;
  await navigation().open(lampDevice);

  assert.deepEqual(home.requests, [
    { type: nodesRequest, fields: {} },
    { type: nodesRequest, fields: {} },
  ]);
  assert.deepEqual(shown, ["file:///house/esphome/lamp.yaml"]);
  assert.deepEqual(messages, []);
});

test("only ask the home when it offers the capability", async () => {
  const outdated = remote(undefined, ["editor.files"]);
  active = outdated;
  await navigation().open(lampDevice);

  assert.deepEqual(outdated.requests, []);
  assert.deepEqual(shown, []);
  assert.deepEqual(fsCalls, []);
  assert.equal(messages.length, 1);

  active = undefined;
  await navigation().open(lampDevice);
  assert.deepEqual(shown, []);
  assert.deepEqual(fsCalls, []);
});

test("ignore unrelated and unlinked folders, but use every linked one", async () => {
  // The match in /other is not linked, so /house stays the only candidate.
  active = remote();
  await navigation().open(lampDevice);
  assert.deepEqual(shown, ["file:///house/esphome/lamp.yaml"]);
  assert.ok(!fsCalls.some((call) => call.includes("file:/other/")));

  // Linking /other as well makes the same node name ambiguous.
  linkedNames.add("other");
  shown = [];
  messages = [];
  await navigation().open(lampDevice);
  assert.deepEqual(shown, []);
  assert.equal(messages.length, 1);
});

test("never read a secrets file or a folder Spook mounts itself", async () => {
  active = remote();
  await navigation().open(lampDevice);

  assert.ok(!fsCalls.some((call) => call.includes("secrets.yaml")));
  assert.ok(!fsCalls.some((call) => call.startsWith("readFile spook:")));
  assert.deepEqual(shown, ["file:///house/esphome/lamp.yaml"]);
});

test("decline two linked files with the same node name", async () => {
  files.set("file:/house/esphome/kitchen/lamp-copy.yaml", lamp);
  active = remote();
  await navigation().open(lampDevice);

  assert.deepEqual(shown, []);
  assert.equal(messages.length, 1);
});

test("say so when no linked firmware matches", async () => {
  active = remote({ [lampDevice]: "lamp", [garageDevice]: "garage" });
  await navigation().open(garageDevice);
  assert.deepEqual(shown, []);
  assert.equal(messages.length, 1);

  // A device the home does not know has no node name to look for.
  messages = [];
  fsCalls = [];
  await navigation().open(unknownDevice);
  assert.deepEqual(shown, []);
  assert.deepEqual(fsCalls, []);
  assert.equal(messages.length, 1);

  // No linked folder has an esphome directory at all.
  messages = [];
  linkedNames = new Set(["mounted"]);
  await navigation().open(lampDevice);
  assert.deepEqual(shown, []);
  assert.equal(messages.length, 1);
});

test("decline malformed node lists from the home", async () => {
  for (const nodes of [
    () => ({ nodes: undefined }),
    null,
    [],
    "lamp",
    { [lampDevice]: 42 },
    { [lampDevice]: ["lamp"] },
  ]) {
    active = remote(nodes);
    fsCalls = [];
    shown = [];
    await navigation().open(lampDevice);
    assert.deepEqual(shown, [], String(nodes));
    assert.deepEqual(fsCalls, [], String(nodes));
  }

  shown = [];
  active = remote(() => {
    throw new Error("Unknown command");
  });
  await navigation().open(lampDevice);
  assert.deepEqual(shown, []);
});

test("read nothing in an untrusted workspace", async () => {
  workspace.isTrusted = false;
  active = remote();
  await navigation().open(lampDevice);

  assert.deepEqual(fsCalls, []);
  assert.deepEqual(shown, []);

  edit("/house/esphome/lamp.yaml");
  await navigation().impact();
  assert.deepEqual(fsCalls, []);
  assert.deepEqual(diagrams, []);
});

test("drop the answer when the connection switches during the request", async () => {
  const first = remote();
  const second = remote();
  active = first;
  onRequest = () => {
    active = second;
  };
  await navigation().open(lampDevice);

  assert.deepEqual(shown, []);
  assert.deepEqual(fsCalls, []);
  assert.deepEqual(messages, []);

  active = first;
  onRequest = () => {
    active = undefined;
  };
  await navigation().open(lampDevice);
  assert.deepEqual(shown, []);
  assert.deepEqual(messages, []);
});

test("drop the scan when the connection or trust changes midway", async () => {
  active = remote();
  onStat = () => {
    active = remote();
  };
  await navigation().open(lampDevice);
  assert.deepEqual(shown, []);
  assert.deepEqual(messages, []);

  active = remote();
  onStat = () => {
    workspace.isTrusted = false;
  };
  await navigation().open(lampDevice);
  assert.deepEqual(shown, []);
});

test("drop the scan when the linked folders change midway", async () => {
  active = remote();
  onStat = () => {
    linkedNames.delete("house");
  };
  await navigation().open(lampDevice);
  assert.deepEqual(shown, []);
});

test("show the impact of the active firmware file", async () => {
  const home = remote();
  active = home;
  edit("/house/esphome/porch.yaml");
  await navigation().impact();

  assert.deepEqual(home.requests, [{ type: nodesRequest, fields: {} }]);
  assert.equal(diagrams.length, 1);
  assert.equal(diagrams[0].remote, home);
  assert.equal(diagrams[0].id, porchDevice);
  assert.equal(diagrams[0].name, "porch");
  assert.deepEqual(messages, []);
});

test("only show impact for linked firmware files", async () => {
  active = remote();

  window.activeTextEditor = undefined;
  await navigation().impact();
  assert.deepEqual(diagrams, []);

  // The same firmware in a folder that is not linked to this home.
  edit("/other/esphome/lamp.yaml");
  await navigation().impact();
  assert.deepEqual(diagrams, []);
  assert.ok(!fsCalls.some((call) => call.includes("file:/other/")));

  // Linked, but not firmware.
  edit("/house/configuration.yaml");
  await navigation().impact();
  assert.deepEqual(diagrams, []);

  // Outside every workspace folder.
  files.set("file:/loose/esphome/lamp.yaml", lamp);
  edit("/loose/esphome/lamp.yaml");
  await navigation().impact();
  assert.deepEqual(diagrams, []);

  // A folder Spook mounts itself.
  edit("/mounted/esphome/lamp.yaml", "spook");
  await navigation().impact();
  assert.deepEqual(diagrams, []);
});

test("decline impact when the node is missing or ambiguous on the home", async () => {
  edit("/house/esphome/lamp.yaml");

  active = remote({ [porchDevice]: "porch" });
  await navigation().impact();
  assert.deepEqual(diagrams, []);

  active = remote({ [lampDevice]: "lamp", [garageDevice]: "lamp" });
  await navigation().impact();
  assert.deepEqual(diagrams, []);

  const outdated = remote(undefined, ["editor.files"]);
  active = outdated;
  await navigation().impact();
  assert.deepEqual(diagrams, []);
  assert.deepEqual(outdated.requests, []);

  active = undefined;
  await navigation().impact();
  assert.deepEqual(diagrams, []);
});

test("decline impact for firmware that does not name itself", async () => {
  active = remote();
  files.set(
    "file:/house/esphome/shared.yaml",
    "esphome:\n  name: lamp\npackages: !include common.yaml\n",
  );
  edit("/house/esphome/shared.yaml");
  await navigation().impact();
  assert.deepEqual(diagrams, []);
});

test("drop impact when the connection switches during the request", async () => {
  edit("/house/esphome/lamp.yaml");
  active = remote();
  onRequest = () => {
    active = remote();
  };
  await navigation().impact();
  assert.deepEqual(diagrams, []);
  assert.deepEqual(messages, []);
});
