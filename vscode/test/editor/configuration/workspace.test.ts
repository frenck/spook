import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { TextDocument, Uri, WorkspaceFolder } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace = {}, FileType = { File: 1, Directory: 2 };
  export class FileSystemError extends Error {}
  export const FileChangeType = { Changed: 1, Created: 2, Deleted: 3 }, window = {};
  export class RelativePattern {}
  export const Uri = { joinPath: (root, ...parts) => ({
    ...root, path: [root.path, ...parts].join("/"),
    toString() { return this.scheme + "://" + this.authority + this.path }
  }) };
`);
const { workspace, FileChangeType } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { configurationProjects, projectUri } =
  await import("../../../src/editor/configuration/workspace.ts");
const { remoteConfigurationChanges } =
  await import("../../../src/editor/configuration/watchers.ts");
hooks.deregister();

test("a directory include leaves documents in ESPHome language mode to ESPHome", async () => {
  const folder = { uri: { path: "/home", scheme: "file" } };
  workspace.isTrusted = true;
  workspace.getWorkspaceFolder = () => folder;
  workspace.textDocuments = [];
  workspace.fs = {
    async readDirectory({ path }: Uri) {
      return path === "/home"
        ? [
            ["configuration.yaml", 1],
            ["packages", 2],
          ]
        : [["porch.yaml", 1]];
    },
    async stat() {
      return { type: 1, size: 100 };
    },
    async readFile({ path }: Uri) {
      return new TextEncoder().encode(
        path.endsWith("configuration.yaml")
          ? "homeassistant:\n  packages: !include_dir_named packages"
          : "esphome:\n  name: porch",
      );
    },
  };
  const projects = configurationProjects();
  function doc(languageId: string) {
    return {
      uri: { path: "/home/packages/porch.yaml", scheme: "file" },
      languageId,
      version: 1,
    } as TextDocument;
  }
  assert.equal((await projects.get(doc("yaml")))?.path, "packages/porch.yaml");
  assert.equal(await projects.get(doc("esphome")), undefined);
  assert.ok(await projects.get(doc("spook-yaml")));
  projects.dispose();
});

function nested(scheme = "vscode-remote") {
  function uri(path: string) {
    return {
      path,
      scheme,
      authority: "ssh-remote+studio",
      toString() {
        return scheme + "://ssh-remote+studio" + path;
      },
    } as Uri;
  }
  const parent = { uri: uri("/home") } as WorkspaceFolder;
  const child = { uri: uri("/home/child") } as WorkspaceFolder;
  const roots = [parent];
  const accessed: string[] = [];
  workspace.isTrusted = true;
  workspace.workspaceFolders = roots;
  workspace.getWorkspaceFolder = (target: Uri) =>
    roots.find(
      ({ uri }) =>
        target.path === uri.path || target.path.startsWith(uri.path + "/"),
    );
  workspace.textDocuments = [];
  workspace.fs = {
    async readDirectory({ path }: Uri) {
      accessed.push(path);
      return path === "/home"
        ? [
            ["configuration.yaml", 1],
            ["child", 2],
          ]
        : [
            ["configuration.yaml", 1],
            ["automations.yaml", 1],
          ];
    },
    async stat({ path }: Uri) {
      accessed.push(path);
      return { type: 1, size: 100 };
    },
    async readFile({ path }: Uri) {
      accessed.push(path);
      return new TextEncoder().encode(
        path === "/home/configuration.yaml"
          ? "automation: !include child/automations.yaml"
          : path.endsWith("configuration.yaml")
            ? "automation: !include automations.yaml"
            : path.endsWith("secrets.yaml")
              ? "key: private"
              : "[]",
      );
    },
  };
  return {
    projects: configurationProjects(),
    parent,
    child,
    accessed,
    mount() {
      roots.unshift(child);
    },
    doc: {
      uri: uri("/home/child/automations.yaml"),
      version: 1,
    } as TextDocument,
  };
}

test("retry a failed remote root listing without waiting for a file change", async () => {
  const { projects, parent } = nested();
  const list = workspace.fs.readDirectory;
  let attempts = 0;
  workspace.fs.readDirectory = async (uri: Uri) => {
    if (uri.path === parent.uri.path && ++attempts === 1)
      throw new Error("Remote disconnected");
    return list(uri);
  };
  assert.equal(await projects.forFolder(parent), undefined);
  const recovered = await projects.forFolder(parent);
  assert.ok(recovered);
  assert.ok(recovered.data.links.has("child/automations.yaml"));
  assert.equal((await projects.forFolder(parent))?.data, recovered.data);
  assert.equal(attempts, 2);
  projects.dispose();
});

test("a parent cannot index, list or look up secrets in a nested remote root", async () => {
  const { projects, parent, child, accessed, mount, doc } = nested();
  mount();
  const project = await projects.forFolder(parent);
  assert.ok(project);
  assert.deepEqual([...project.data.links.keys()], ["configuration.yaml"]);
  const secrets = await project.secrets.get("child/automations.yaml");
  assert.ok(secrets.incomplete);
  assert.equal(secrets.keys.size, 0);
  assert.ok(!accessed.some((path) => path.startsWith("/home/child")));
  assert.equal((await projects.get(doc))?.folder, child);
  projects.dispose();
});

test("adding a nested root invalidates previous links, reads and cached secret names", async () => {
  const { projects, parent, mount, doc } = nested();
  const source = await projects.get(doc);
  assert.ok(source);
  assert.equal(source.folder, parent);
  assert.ok((await source.secrets()).keys.has("key"));
  mount();
  assert.equal(source.current(), false);
  assert.equal((await source.secrets()).keys.size, 0);
  await assert.rejects(source.data.readSource(source.path));
  const updated = await projects.forFolder(parent);
  assert.ok(updated);
  assert.equal(updated.data.links.has(source.path), false);
  projects.dispose();
});

test("discard a remote response if its file changed workspace ownership during the read", async () => {
  const { projects, parent, mount } = nested();
  const read = workspace.fs.readFile;
  workspace.fs.readFile = async (uri: Uri) => {
    const bytes = await read(uri);
    if (uri.path.endsWith("automations.yaml")) mount();
    return bytes;
  };
  assert.equal(await projects.forFolder(parent), undefined);
  projects.dispose();
});

test("closing a dirty include during indexing cannot put discarded text back in the cache", async () => {
  const { projects, parent, doc } = nested();
  workspace.textDocuments = [
    {
      ...doc,
      isDirty: true,
      getText() {
        queueMicrotask(() => {
          workspace.textDocuments = [];
          projects.edit(parent, doc.uri);
        });
        return "- alias: Unsaved\n  actions: !include unsaved.yaml";
      },
    },
  ];
  assert.equal(await projects.forFolder(parent), undefined);
  const reopened = await projects.get(doc);
  assert.ok(reopened);
  assert.equal(await reopened.data.readSource(reopened.path), "[]");
  assert.deepEqual(reopened.links, []);
  projects.dispose();
});

test("another file changing during indexing does not leave a document without its project", async () => {
  for (const change of ["edit", "invalidate"] as const) {
    const { projects, parent, doc } = nested();
    const { readFile } = workspace.fs;
    let reads = 0;
    workspace.fs.readFile = async (uri: Uri) => {
      if (uri.path === "/home/configuration.yaml" && ++reads === 1)
        projects[change](parent, projectUri(parent, "scripts.yaml"));
      return readFile(uri);
    };

    const source = await projects.get(doc);
    assert.equal(source?.path, "child/automations.yaml", change);
    assert.ok(source.current());
    assert.equal(reads, 2);
    projects.dispose();
  }
});

test("a failed read is not repeated for the same request", async () => {
  const { projects, doc } = nested();
  let listings = 0;
  workspace.fs.readDirectory = async () => {
    listings++;
    throw new Error("Unavailable");
  };
  assert.equal(await projects.get(doc), undefined);
  assert.equal(listings, 1);
  projects.dispose();
});

test("do not read a project again for a document that changed or keeps being overtaken", async () => {
  const { projects, parent, doc } = nested();
  const { readFile } = workspace.fs;
  let reads = 0;
  workspace.fs.readFile = async (uri: Uri) => {
    if (uri.path === "/home/configuration.yaml") {
      reads++;
      projects.edit(parent, projectUri(parent, "scripts.yaml"));
    }
    return readFile(uri);
  };
  assert.equal(await projects.get(doc), undefined);
  assert.equal(reads, 3);

  reads = 0;
  const typing = { ...doc } as { version: number } & TextDocument;
  const pending = projects.get(typing);
  typing.version++;
  assert.equal(await pending, undefined);
  assert.equal(reads, 1);
  projects.dispose();
});

test("a document opened while a remote read is pending supplies the indexed YAML", async () => {
  const { projects, doc } = nested();
  const read = workspace.fs.readFile;
  workspace.fs.readFile = async (uri: Uri) => {
    const bytes = await read(uri);
    if (uri.path.endsWith("automations.yaml"))
      workspace.textDocuments = [
        { ...doc, getText: () => "- actions: !include current.yaml" },
      ];
    return bytes;
  };
  const source = await projects.get(doc);
  assert.ok(source);
  assert.deepEqual(
    source.links.map((link) => link.path),
    ["current.yaml"],
  );
  projects.dispose();
});

test("content changes on a home refresh just the changed include and structural events rescan the folder", async () => {
  const { projects, parent, doc, accessed } = nested("spook-config");
  const source = await projects.get(doc);
  assert.ok(source);
  // Every file is looked at before it is read.
  assert.deepEqual(accessed, [
    "/home",
    "/home/configuration.yaml",
    "/home/configuration.yaml",
    "/home/child",
    "/home/child/automations.yaml",
    "/home/child/automations.yaml",
  ]);
  // A log that grows says nothing about the configuration.
  assert.equal(
    remoteConfigurationChanges(projects, [
      {
        type: FileChangeType.Changed,
        uri: projectUri(parent, "home-assistant.log"),
      },
    ]),
    undefined,
  );
  assert.equal(source.current(), true);
  accessed.length = 0;
  const read = workspace.fs.readFile;
  workspace.fs.readFile = async (uri: Uri) => {
    const bytes = await read(uri);
    return uri.path === doc.uri.path
      ? new TextEncoder().encode("- actions: !include missing.yaml")
      : bytes;
  };
  assert.equal(
    remoteConfigurationChanges(projects, [
      { type: FileChangeType.Changed, uri: doc.uri },
    ]),
    parent,
  );
  assert.equal(source.current(), false);
  const updated = await projects.get(doc);
  assert.deepEqual(
    updated?.links.map((link) => link.path),
    ["missing.yaml"],
  );
  assert.deepEqual(accessed, [doc.uri.path, doc.uri.path]);
  for (const [type, uri] of [
    [FileChangeType.Created, doc.uri],
    [FileChangeType.Deleted, doc.uri],
    [FileChangeType.Changed, parent.uri],
  ] as const) {
    accessed.length = 0;
    remoteConfigurationChanges(projects, [{ type, uri }]);
    await projects.forFolder(parent);
    assert.ok(accessed.includes("/home"));
    assert.ok(accessed.includes("/home/configuration.yaml"));
  }
  projects.dispose();
});

test("a folder with a dot in its name comes and goes with its files", async () => {
  const { projects, parent } = nested("spook-config");
  let folders = ["kitchen.v2"];
  workspace.fs.readDirectory = async ({ path }: Uri) =>
    path === "/home"
      ? [
          ["configuration.yaml", 1],
          ["packages", 2],
        ]
      : path === "/home/packages"
        ? folders.map((name) => [name, 2])
        : [["lights.yaml", 1]];
  workspace.fs.readFile = async ({ path }: Uri) =>
    new TextEncoder().encode(
      path === "/home/configuration.yaml"
        ? "homeassistant:\n  packages: !include_dir_named packages"
        : "script: {}",
    );
  const files = async () => [
    ...(await projects.forFolder(parent))!.data.links.keys(),
  ];
  assert.deepEqual(await files(), [
    "configuration.yaml",
    "packages/kitchen.v2/lights.yaml",
  ]);

  const change = (type: number, path: string) =>
    remoteConfigurationChanges(projects, [
      { type, uri: projectUri(parent, path) },
    ]);
  folders = [];
  change(FileChangeType.Deleted, "packages/kitchen.v2");
  assert.deepEqual(await files(), ["configuration.yaml"]);
  folders = ["porch.v3"];
  change(FileChangeType.Created, "packages/porch.v3");
  assert.deepEqual(await files(), [
    "configuration.yaml",
    "packages/porch.v3/lights.yaml",
  ]);

  // The database is next to the configuration, and is written all the time.
  assert.equal(
    change(FileChangeType.Created, "home-assistant_v2.db-wal"),
    undefined,
  );
  projects.dispose();
});

test("an open file the home does not give any more is not read from its editor", async () => {
  const { projects, doc, accessed } = nested("spook-config");
  workspace.textDocuments = [
    {
      ...doc,
      getText: () => {
        accessed.push("read open file");
        return "[]";
      },
    },
  ];
  const { stat } = workspace.fs;
  workspace.fs.stat = async (uri: Uri) => {
    if (uri.path !== doc.uri.path) return stat(uri);
    accessed.push("stat " + uri.path);
    throw Error("closed");
  };
  assert.equal(await projects.get(doc), undefined);
  assert.ok(accessed.includes("stat " + doc.uri.path));
  assert.ok(!accessed.includes("read open file"));
  projects.dispose();
});

test("oversized bytes from a home are never indexed", async () => {
  const { projects, doc } = nested("spook-config");
  const read = workspace.fs.readFile;
  workspace.fs.readFile = async (uri: Uri) =>
    uri.path === doc.uri.path ? new Uint8Array(1_000_001) : read(uri);
  assert.equal(await projects.get(doc), undefined);
  projects.dispose();
});

test("folders on a home are read four files at a time, and open files are looked at together", async () => {
  const { projects, parent } = nested("spook-config");
  const names = Array.from(
    { length: 32 },
    (_, i) => "file_" + String(i).padStart(2, "0") + ".yaml",
  );
  const paths = names.map((name) => "child/" + name);
  let downloads = 0,
    pending = 0,
    peak = 0,
    looks = 0;
  let open = false;
  workspace.fs = {
    async readDirectory({ path }: Uri) {
      return path === "/home"
        ? [
            ["configuration.yaml", 1],
            ["child", 2],
          ]
        : names.map((name) => [name, 1]);
    },
    async readFile({ path }: Uri) {
      if (path.endsWith("configuration.yaml"))
        return new TextEncoder().encode("script: !include_dir_named child");
      downloads++;
      peak = Math.max(peak, ++pending);
      await new Promise<void>((resolve) => setImmediate(resolve));
      pending--;
      if (path.endsWith(names[1])) throw Error("unavailable");
      return new TextEncoder().encode("sequence: []");
    },
    async stat({ path }: Uri) {
      if (open && !path.endsWith("configuration.yaml")) {
        looks++;
        await new Promise<void>((resolve) => setImmediate(resolve));
        // All at the same moment, so the folder can answer with one list.
        assert.equal(looks, names.length);
        if (path.endsWith(names[1])) throw Error("closed");
      }
      return { type: 1, size: 12 };
    },
  };
  const expected = ["configuration.yaml", ...paths.filter((_, i) => i !== 1)];
  const cold = await projects.forFolder(parent);
  assert.deepEqual([...cold!.data.links.keys()], expected);
  assert.equal(peak, 4);
  assert.equal(downloads, names.length);

  open = true;
  const readBuffers = new Set<number>();
  workspace.textDocuments = paths.map((path, i) => {
    const uri = projectUri(parent, path);
    projects.edit(parent, uri);
    return {
      uri,
      getText() {
        readBuffers.add(i);
        return "sequence: []";
      },
    };
  });
  const edited = await projects.forFolder(parent);
  assert.deepEqual([...edited!.data.links.keys()], expected);
  assert.equal(downloads, names.length);
  assert.equal(readBuffers.size, names.length - 1);
  assert.ok(!readBuffers.has(1));
  projects.dispose();
});

test("nested includes on a home share one read budget and preserve depth-first order", async () => {
  const { projects, parent } = nested("spook-config");
  const names = ["a.yaml", "b.yaml", "c.yaml", "d.yaml", "e.yaml"];
  let pending = 0,
    peak = 0;
  workspace.fs = {
    async readDirectory({ path }: Uri) {
      return path === "/home"
        ? [
            ["configuration.yaml", 1],
            ["outer", 2],
            ["inner", 2],
          ]
        : names.map((name) => [name, 1]);
    },
    async readFile({ path }: Uri) {
      peak = Math.max(peak, ++pending);
      if (path.endsWith("a.yaml")) await Promise.resolve();
      else await new Promise<void>((resolve) => setImmediate(resolve));
      pending--;
      const text = path.endsWith("configuration.yaml")
        ? "script: !include_dir_named outer"
        : path.endsWith("outer/a.yaml")
          ? "sequence: !include_dir_merge_list ../inner"
          : "[]";
      return new TextEncoder().encode(text);
    },
    stat: async () => ({ type: 1, size: 12 }),
  };
  const result = await projects.forFolder(parent);
  assert.deepEqual(
    [...result!.data.links.keys()],
    [
      "configuration.yaml",
      "outer/a.yaml",
      ...names.map((name) => "inner/" + name),
      ...names.slice(1).map((name) => "outer/" + name),
    ],
  );
  assert.equal(peak, 4);
  projects.dispose();
});
