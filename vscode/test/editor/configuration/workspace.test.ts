import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import type { TextDocument, Uri as Resource, WorkspaceFolder } from "vscode";

import { fakeDocument } from "../../document.ts";
import { fakeVscode } from "../../fake-vscode.ts";

const { workspace, FileChangeType, Uri } = fakeVscode();

const { configurationProjects, projectUri } =
  await import("../../../src/editor/configuration/workspace.ts");
const { remoteConfigurationChanges } =
  await import("../../../src/editor/configuration/watchers.ts");

test("a directory include leaves documents in ESPHome language mode to ESPHome", async () => {
  const folder = { uri: { path: "/home", scheme: "file" } };
  workspace.isTrusted = true;
  workspace.getWorkspaceFolder = () => folder;
  workspace.textDocuments = [];
  workspace.fs = {
    async readDirectory({ path }: Resource) {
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
    async readFile({ path }: Resource) {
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

// A home that has the files of the workspace. It gives ten in one answer.
function homeFolder() {
  const closed = new Set<string>();
  const markers = new Map<string, string>();
  const questions: string[][] = [];
  const marker = (path: string) => markers.get(path) ?? "one";
  return {
    closed,
    markers,
    questions,
    list: async (uri: Resource) => ({
      entries: await workspace.fs.readDirectory(uri),
      cut: false,
    }),
    lookAhead: async () => {},
    known: ({ path }: Resource) =>
      closed.has(path)
        ? { closed: "keys", size: 0 }
        : { marker: marker(path), size: 0 },
    async read(uris: Resource[]) {
      questions.push(uris.map(({ path }) => path));
      await setImmediate();
      return Promise.all(
        uris.slice(0, 10).map(async (uri) => {
          if (closed.has(uri.path)) return Error("closed");
          const bytes: Uint8Array = await workspace.fs.readFile(uri);
          return { marker: marker(uri.path), bytes };
        }),
      );
    },
  };
}

function nested(scheme = "vscode-remote") {
  const uri = (path: string) =>
    Uri.from({ scheme, authority: "ssh-remote+studio", path });
  const parent = { uri: uri("/home") } as WorkspaceFolder;
  const child = { uri: uri("/home/child") } as WorkspaceFolder;
  const roots = [parent];
  const accessed: string[] = [];
  workspace.isTrusted = true;
  workspace.workspaceFolders = roots;
  workspace.getWorkspaceFolder = (target: Resource) =>
    roots.find(
      ({ uri }) =>
        target.path === uri.path || target.path.startsWith(uri.path + "/"),
    );
  workspace.textDocuments = [];
  workspace.fs = {
    async readDirectory({ path }: Resource) {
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
    async stat({ path }: Resource) {
      accessed.push(path);
      return { type: 1, size: 100 };
    },
    async readFile({ path }: Resource) {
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
  const projects = configurationProjects();
  const home = homeFolder();
  projects.readHomesWith(home);
  return {
    projects,
    home,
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
  workspace.fs.readDirectory = async (uri: Resource) => {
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
  workspace.fs.readFile = async (uri: Resource) => {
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
    workspace.fs.readFile = async (uri: Resource) => {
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
  workspace.fs.readFile = async (uri: Resource) => {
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
  workspace.fs.readFile = async (uri: Resource) => {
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

test("content changes on a home read again just the include that changed, came or went", async () => {
  const { projects, home, parent, doc, accessed } = nested("spook-config");
  const source = await projects.get(doc);
  assert.ok(source);
  assert.deepEqual(accessed, [
    "/home",
    "/home/configuration.yaml",
    "/home/child",
    doc.uri.path,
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
  workspace.fs.readFile = async (uri: Resource) => {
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
  // Both folders are listed again, for what an include finds there now.
  assert.deepEqual(accessed, ["/home", "/home/child", doc.uri.path]);
  for (const [type, uri] of [
    [FileChangeType.Created, doc.uri],
    [FileChangeType.Deleted, doc.uri],
    [FileChangeType.Changed, parent.uri],
  ] as const) {
    for (const found of [[doc.uri.path], []]) {
      accessed.length = 0;
      home.markers.set(doc.uri.path, "another " + type);
      remoteConfigurationChanges(projects, [{ type, uri }]);
      await projects.forFolder(parent);
      // The home says whether it is another file, and not the event.
      assert.deepEqual(accessed, ["/home", "/home/child", ...found]);
    }
  }
  projects.dispose();
});

test("a folder with a dot in its name comes and goes with its files", async () => {
  const { projects, parent } = nested("spook-config");
  let folders = ["kitchen.v2"];
  workspace.fs.readDirectory = async ({ path }: Resource) =>
    path === "/home"
      ? [
          ["configuration.yaml", 1],
          ["packages", 2],
        ]
      : path === "/home/packages"
        ? folders.map((name) => [name, 2])
        : [["lights.yaml", 1]];
  workspace.fs.readFile = async ({ path }: Resource) =>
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
  const { projects, home, doc, accessed } = nested("spook-config");
  workspace.textDocuments = [
    {
      ...doc,
      getText: () => {
        accessed.push("read open file");
        return "[]";
      },
    },
  ];
  home.closed.add(doc.uri.path);
  assert.equal(await projects.get(doc), undefined);
  assert.ok(home.questions.flat().includes(doc.uri.path));
  assert.ok(!accessed.includes("read open file"));
  projects.dispose();
});

test("files on a home are asked for together, and open ones are not asked for", async () => {
  const { projects, home, parent } = nested("spook-config");
  const { questions } = home;
  const names = Array.from(
    { length: 32 },
    (_, i) => "file_" + String(i).padStart(2, "0") + ".yaml",
  );
  const paths = names.map((name) => "child/" + name);
  home.closed.add("/home/" + paths[1]);
  workspace.fs = {
    async readDirectory({ path }: Resource) {
      return path === "/home"
        ? [
            ["configuration.yaml", 1],
            ["child", 2],
          ]
        : names.map((name) => [name, 1]);
    },
    readFile: async ({ path }: Resource) =>
      new TextEncoder().encode(
        path.endsWith("configuration.yaml")
          ? "script: !include_dir_named child"
          : "sequence: []",
      ),
  };
  const expected = ["configuration.yaml", ...paths.filter((_, i) => i !== 1)];
  const cold = await projects.forFolder(parent);
  assert.deepEqual([...cold!.data.links.keys()], expected);
  assert.deepEqual(
    questions.map((asked) => asked.length),
    [1, 32, 22, 12, 2],
  );

  const readBuffers = new Set<number>();
  workspace.textDocuments = paths.map((path, i) => {
    const uri = projectUri(parent, path);
    projects.edit(parent, uri);
    return fakeDocument(
      () => {
        readBuffers.add(i);
        return "sequence: []";
      },
      { uri },
    );
  });
  const edited = await projects.forFolder(parent);
  assert.deepEqual([...edited!.data.links.keys()], expected);
  // Whether a closed one is still closed is the only question left.
  assert.deepEqual(questions.slice(5), [["/home/" + paths[1]]]);
  assert.equal(readBuffers.size, names.length - 1);
  assert.ok(!readBuffers.has(1));
  projects.dispose();
});

test("nested includes on a home take one question each and preserve depth-first order", async () => {
  const { projects, home, parent } = nested("spook-config");
  const names = ["a.yaml", "b.yaml", "c.yaml", "d.yaml", "e.yaml"];
  const textOf = (path: string) =>
    path.endsWith("configuration.yaml")
      ? "script: !include_dir_named outer"
      : path.endsWith("outer/a.yaml")
        ? "sequence: !include_dir_merge_list ../inner"
        : "[]";
  workspace.fs = {
    async readDirectory({ path }: Resource) {
      return path === "/home"
        ? [
            ["configuration.yaml", 1],
            ["outer", 2],
            ["inner", 2],
          ]
        : names.map((name) => [name, 1]);
    },
    readFile: async ({ path }: Resource) =>
      new TextEncoder().encode(textOf(path)),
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
  assert.deepEqual(
    home.questions.map(([first]) => first),
    ["/home/configuration.yaml", "/home/outer/a.yaml", "/home/inner/a.yaml"],
  );
  projects.dispose();
});

test("a folder on a disk is asked file by file, and only for what it needs", async () => {
  const { projects, parent } = nested("file");
  const files: Record<string, string> = {
    "configuration.yaml":
      "automation: !include automations.yaml\nscript: !include_dir_named scripts\n",
    "automations.yaml": "[]",
    "scripts/hall.yaml":
      "use_blueprint:\n  path: me/lamp.yaml\n  input: {lamp: light.hall}\n",
    "scripts/porch.yaml": "sequence: []",
    "blueprints/script/me/lamp.yaml":
      "blueprint:\n  name: Lamp\n  domain: script\n  input:\n    lamp:\n      selector: {entity: {}}\nsequence: []\n",
  };
  const asked: string[] = [];
  const pathOf = ({ path }: Resource) => path.slice("/home/".length);
  workspace.fs = {
    async readDirectory(uri: Resource) {
      const path = pathOf(uri);
      asked.push("list " + path);
      const below = Object.keys(files)
        .filter((file) => !path || file.startsWith(path + "/"))
        .map((file) => file.slice(path ? path.length + 1 : 0).split("/"));
      return [
        ...new Map(below.map(([name, ...rest]) => [name, rest.length ? 2 : 1])),
      ];
    },
    async stat(uri: Resource) {
      asked.push("stat " + pathOf(uri));
      return { type: 1, size: 12 };
    },
    async readFile(uri: Resource) {
      asked.push("read " + pathOf(uri));
      return new TextEncoder().encode(files[pathOf(uri)]);
    },
  };
  const file = (path: string) => ["stat " + path, "read " + path];

  await projects.forFolder(parent);
  assert.deepEqual(asked, [
    "list ",
    ...file("configuration.yaml"),
    ...file("automations.yaml"),
    "list scripts",
    ...file("scripts/hall.yaml"),
    ...file("scripts/porch.yaml"),
    "list blueprints",
    "list blueprints/script",
    "list blueprints/script/me",
    ...file("blueprints/script/me/lamp.yaml"),
  ]);

  asked.length = 0;
  projects.edit(parent, projectUri(parent, "scripts/porch.yaml"));
  await projects.forFolder(parent);
  assert.deepEqual(asked, [
    ...file("scripts/porch.yaml"),
    ...file("blueprints/script/me/lamp.yaml"),
    ...file("scripts/hall.yaml"),
  ]);
  projects.dispose();
});
