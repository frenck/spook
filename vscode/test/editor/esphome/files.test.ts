import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Uri, WorkspaceFolder } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const FileType = { File: 1, Directory: 2 };
  export class FileSystemError extends Error { code = "FileNotFound" }
  export const Uri = {
    joinPath: (uri, name) => ({
      ...uri, path: uri.path + "/" + name,
      toString() { return this.scheme + ":" + this.path }
    })
  };
  export const workspace = {};
`);
const { workspace, FileSystemError } = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const { findFirmware, firmwareName } =
  await import("../../../src/editor/esphome/files.ts");
hooks.deregister();

function uri(path: string) {
  return {
    scheme: "file",
    path,
    toString() {
      return "file:" + path;
    },
  } as Uri;
}

const home = { uri: uri("/home") } as WorkspaceFolder;
const away = { uri: uri("/away") } as WorkspaceFolder;
const root = "/home/esphome";
const file = root + "/room/device.yml";
const source = "esphome:\n  name: lamp";
const current = () => true;

function host(tree: Record<string, string | number>) {
  const reads: string[] = [];
  workspace.isTrusted = true;
  workspace.textDocuments = [];
  workspace.fs = {
    async stat({ path }: Uri) {
      const item = tree[path];
      if (item === undefined) throw new FileSystemError();
      return typeof item === "string"
        ? { type: 1, size: item.length }
        : { type: item };
    },
    async readDirectory({ path }: Uri) {
      return Object.entries(tree)
        .filter(([key]) => key.slice(0, key.lastIndexOf("/")) === path)
        .map(([key, item]) => [
          key.slice(path.length + 1),
          typeof item === "string" ? 1 : item,
        ]);
    },
    async readFile({ path }: Uri) {
      reads.push(path);
      return new TextEncoder().encode(String(tree[path]));
    },
  };
  return reads;
}

test("matches the exact name in open YAML across linked roots", async () => {
  const reads = host({ [root]: 2, [root + "/room"]: 2, [file]: source });
  workspace.textDocuments = [
    {
      uri: uri(file),
      isDirty: true,
      getText: () => source + "-new",
      positionAt: () => source.length + 4,
      offsetAt: (position: number) => position,
    },
  ];
  assert.deepEqual(await findFirmware([home], "lamp", current), {
    problem: "missing",
  });
  const result = await findFirmware([away, home], "lamp-new", current);
  assert.ok("uri" in result);
  assert.equal(result.uri.path, file);
  assert.equal(await firmwareName(home, uri(file)), "lamp-new");
  assert.deepEqual(reads, []);
});

test("never guesses from filenames or chooses between two nodes", async () => {
  host({
    [root]: 2,
    [root + "/lamp.yaml"]: "esphome: {name: other}",
    [root + "/a.yaml"]: source,
    "/away/esphome": 2,
    "/away/esphome/b.yaml": source,
  });
  assert.deepEqual(await findFirmware([home, away], "lamp", current), {
    problem: "ambiguous",
  });
  const result = await findFirmware([home], "lamp", current);
  assert.ok("uri" in result);
  assert.equal(result.uri.path, root + "/a.yaml");
});

test("excludes secrets, hidden paths, symlinks and traversal in both directions", async () => {
  const paths = [
    "/home/lamp.yaml",
    root + "/Secrets.YML",
    root + "/.cache.yaml",
    root + "/.esphome/device.yaml",
    root + "/../escape.yaml",
    root + "/link.yaml",
    root + "/room/device.yml",
    root + "/..\\escape.yaml",
    "/away/esphome/node.yaml",
  ];
  const reads = host({
    ...Object.fromEntries(paths.map((path) => [path, source])),
    [root]: 2,
    [root + "/.esphome"]: 2,
    [root + "/.."]: 2,
    [root + "/link.yaml"]: 65,
    [root + "/room"]: 66,
    "/away/esphome": 66,
  });
  assert.deepEqual(await findFirmware([home, away], "lamp", current), {
    problem: "missing",
  });
  for (const path of paths) {
    assert.equal(await firmwareName(home, uri(path)), undefined);
  }
  assert.equal(await firmwareName(away, uri(paths.at(-1)!)), undefined);
  assert.deepEqual(reads, []);
});

test("a stale, untrusted or oversized scan cannot establish uniqueness", async () => {
  const reads = host({
    [root]: 2,
    [root + "/a.yaml"]: source,
    [root + "/b.yaml"]: " ".repeat(1_000_001),
  });
  const incomplete = { problem: "incomplete" };
  workspace.isTrusted = false;
  assert.deepEqual(await findFirmware([home], "lamp", current), incomplete);
  assert.equal(await firmwareName(home, uri(root + "/a.yaml")), undefined);
  workspace.isTrusted = true;
  assert.deepEqual(await findFirmware([home], "lamp", () => false), incomplete);
  assert.deepEqual(reads, []);
  assert.deepEqual(await findFirmware([home], "lamp", current), incomplete);
  assert.deepEqual(reads, [root + "/a.yaml"]);
});

test("the YAML read budget applies across folders", async () => {
  const tree: Record<string, string | number> = {
    [root]: 2,
    "/away/esphome": 2,
  };
  for (const path of [root, "/away/esphome"]) {
    for (let index = 0; index < 80; index++)
      tree[path + "/" + index + ".yaml"] = "";
  }
  const reads = host(tree);
  assert.deepEqual(await findFirmware([home, away], "lamp", current), {
    problem: "incomplete",
  });
  // The second directory cannot fit in the remaining budget.
  assert.equal(reads.length, 80);
});

test("overlaps at most four reads and checks later batches for duplicates", async () => {
  const tree: Record<string, string | number> = { [root]: 2 };
  for (let i = 0; i < 10; i++)
    tree[root + "/" + i + ".yaml"] = i % 9 === 0 ? source : "";
  const reads = host(tree);
  const read = workspace.fs.readFile;
  let active = 0;
  let peak = 0;
  workspace.fs.readFile = async (file: Uri) => {
    peak = Math.max(peak, ++active);
    const bytes = await read(file);
    active--;
    return bytes;
  };
  assert.deepEqual(await findFirmware([home], "lamp", current), {
    problem: "ambiguous",
  });
  assert.equal(peak, 4);
  assert.equal(reads.length, 10);
});

test("stops scheduling batches when the lookup becomes stale", async () => {
  const tree: Record<string, string | number> = { [root]: 2 };
  for (let i = 0; i < 8; i++) tree[root + "/" + i + ".yaml"] = source;
  const reads = host(tree);
  assert.deepEqual(await findFirmware([home], "lamp", () => !reads.length), {
    problem: "incomplete",
  });
  assert.equal(reads.length, 1);
});
