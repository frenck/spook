import assert from "node:assert/strict";
import test from "node:test";

import type { ExtensionContext, WorkspaceFolder } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";
import type { LogDocuments } from "../../../src/editor/logs/log-documents.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { fakeRemote } from "../../home.ts";
import { workspaceFolder } from "../configuration/files.ts";
import { headerLine, largeLog } from "./large-log.ts";

const providers: { hover?: any; definition?: any; selector?: any } = {};
const vscode = fakeVscode({
  languages: {
    registerHoverProvider(selector, provider) {
      Object.assign(providers, { selector, hover: provider });
      return { dispose() {} };
    },
    registerDefinitionProvider(_, provider) {
      providers.definition = provider;
      return { dispose() {} };
    },
  },
});
const { FileType, Uri, workspace, commands } = vscode;
const { registerLogNavigation } =
  await import("../../../src/editor/logs/log-navigation.ts");
const { logOrigin } = await import("../../../src/editor/logs/log-origin.ts");

const link = FileType.SymbolicLink;
const yaml = '  in "/config/packages/door.yaml", line 12, column 3';
const custom = '  File "/config/custom_components/x/y.py", line 7, in setup';
const core =
  '  File "/usr/src/homeassistant/homeassistant/components/x/y.py", line 7';

const addresses = {
  tab: Uri.from({ scheme: "spook-log", authority: "a", path: "/Log.log" }),
  app: Uri.from({ scheme: "spook-log", authority: "b", path: "/App.log" }),
  restored: Uri.from({ scheme: "spook-log", authority: "c", path: "/x.log" }),
  home: Uri.parse("spook-config://canal/canal/home-assistant.log"),
  older: Uri.parse("spook-config://canal/canal/home-assistant.log.1"),
  otherHome: Uri.parse("spook-config://other/other/home-assistant.log"),
  disk: Uri.file("/house/home-assistant.log"),
  loose: Uri.file("/downloads/home-assistant.log"),
};

function host(version = "2026.12.3") {
  const requests: string[] = [];
  const stats: string[] = [];
  const located: string[] = [];
  const ran: unknown[][] = [];
  // What is on the disk, or in the home.
  const types = new Map<string, number>(
    [
      "file:///house",
      "file:///other",
      "spook-config://canal/canal",
      "spook-config://other/other",
    ].flatMap((root) => [
      [root, FileType.Directory],
      [root + "/packages", FileType.Directory],
      [root + "/packages/door.yaml", FileType.File],
      [root + "/custom_components", FileType.Directory],
      [root + "/custom_components/x", FileType.Directory],
      [root + "/custom_components/x/y.py", FileType.File],
    ]),
  );
  const remote = fakeRemote({
    home: "https://canal.test/",
    client: { homeassistant: version },
    request: async (command: string) => void requests.push(command),
  });
  const entities = [
    { id: "light.hall", state: "on", name: "Hall" },
    { id: "automation.porch_lights", state: "on", name: "Porch lights" },
    // Renamed: the key of the script is still good_night.
    { id: "script.bedtime", state: "off", name: "Bedtime" },
  ];
  const data = {
    attributeLinks: new Map<string, string>(),
    supportsSearch: true,
    supportsEntityRuns: true,
    entities: async () => entities,
    targets: async () => ({
      // In the registry, and without a state.
      lookup: (_: string, id: string) =>
        id === "light.attic"
          ? { id, name: "Attic", disabled: true, search: id }
          : undefined,
      entityLocation: () => undefined,
    }),
    scripts: async () => ({
      entity: (action: string) =>
        action === "script.good_night" ? "script.bedtime" : undefined,
    }),
  } as unknown as HomeData;
  const state = {
    remote: remote as Remote | undefined,
    linked: ["/house"],
    folders: [workspaceFolder("house")] as WorkspaceFolder[],
    types,
  };

  workspace.isTrusted = true;
  Object.defineProperty(workspace, "workspaceFolders", {
    configurable: true,
    get: () => state.folders,
  });
  workspace.getWorkspaceFolder = (uri: any) =>
    state.folders
      .filter((folder) =>
        uri.toString().startsWith(folder.uri.toString() + "/"),
      )
      .at(-1);
  workspace.fs = {
    async stat(uri: any) {
      stats.push(uri.toString());
      const type = types.get(uri.toString());
      if (type === undefined) throw new Error("Not there");
      return { type };
    },
  };
  commands.executeCommand = async (...call: unknown[]) => void ran.push(call);

  const bindings = ["canal", "other"].map((name) => ({
    home: `https://${name}.test/`,
    uri: `spook-config://${name}/${name}`,
    label: name,
  }));
  const context = {
    globalState: { get: () => bindings },
  } as unknown as ExtensionContext;
  const sources = new Map([
    [addresses.tab.toString(), "core"],
    [addresses.app.toString(), "app:mqtt"],
  ]);
  const documents = {
    sourceOf: (uri: any) => sources.get(uri.toString()),
  } as unknown as LogDocuments;
  registerLogNavigation({
    current: () => state.remote,
    data: () => (state.remote ? data : undefined),
    linked: (folder) => state.linked.includes(folder.uri.path),
    fileOf: (path) =>
      state.remote && Uri.parse("spook-config://canal/canal/" + path),
    origin: (uri) => logOrigin(context, documents, uri, state.remote),
    async locate(_, __, { id }) {
      located.push(id);
      return { uri: id } as any;
    },
  });

  // A line in the middle of a great many, below the start of its entry.
  function document(line: string, uri: any = addresses.tab) {
    const lines = Array.from({ length: 20_000 }, () => "nothing");
    lines[9_990] = headerLine("Something");
    lines[10_000] = line;
    return largeLog(lines, { uri });
  }
  const at = (line: string, word: string) => ({
    line: 10_000,
    character: line.indexOf(word) + 1,
  });
  const token = { isCancellationRequested: false };
  return {
    state,
    stats,
    requests,
    located,
    ran,
    data,
    token,
    document,
    hover: (line: string, word: string, doc = document(line)) =>
      providers.hover.provideHover(doc, at(line, word), token),
    go: (line: string, word: string, doc = document(line)) =>
      providers.definition.provideDefinition(doc, at(line, word), token),
  };
}

const textOf = (hover: any) =>
  [hover?.contents ?? []].flat().map(({ value }: any) => value);
const placeOf = (location: any) =>
  location && [
    location.uri.toString(),
    location.range.start?.line ?? location.range.line,
    location.range.start?.character ?? location.range.character,
  ];

test("a line costs a line, and in a file on disk what is above it", async () => {
  const h = host();
  for (const [line, word] of [
    ["light.hall is off", "light"],
    [yaml, "door"],
    [core, "y.py"],
    ["nothing here", "here"],
  ]) {
    const doc = h.document(line);
    await h.hover(line, word, doc);
    await h.go(line, word, doc);
    assert.deepEqual(doc.read, [10_000, 10_000], line);
  }

  const disk = h.document(yaml, addresses.disk);
  await h.go(yaml, "door", disk);
  assert.equal(disk.read.length, 1 + 11);
  // Nothing in the line, so nothing around it.
  const nothing = h.document("nothing here", addresses.disk);
  await h.go("nothing here", "here", nothing);
  assert.deepEqual(nothing.read, [10_000]);

  const other = largeLog(
    Array.from({ length: 20_000 }, () => "light.hall"),
    { uri: addresses.disk },
  );
  assert.equal(await h.hover("light.hall", "light", other), undefined);
  assert.equal(other.read.length, 1 + 401);
});

test("a hover looks for no file, and says nothing about a path", async () => {
  const h = host();
  for (const line of [yaml, custom, core]) await h.hover(line, "config");
  assert.equal(await h.hover(yaml, "door"), undefined);
  assert.equal(await h.hover(custom, "y.py"), undefined);
  assert.deepEqual([h.stats, h.requests], [[], []]);
});

test("an automation and a script have their runs, by the name in the log", async () => {
  const h = host();
  for (const [logger, id, name] of [
    ["automation.porch_lights", "automation.porch_lights", "Porch lights"],
    ["script.good_night", "script.bedtime", "Bedtime"],
  ]) {
    const line = headerLine("Error", {
      logger: "homeassistant.components." + logger,
    });
    const hover = await h.hover(line, logger);
    const [card, runs] = textOf(hover);
    assert.match(card, new RegExp(name));
    assert.match(
      runs,
      /^\$\(history\) \[Runs\]\(command:spook\.showLoggedRuns\?/,
    );
    assert.deepEqual(hover.contents[1].isTrusted, {
      enabledCommands: ["spook.showLoggedRuns"],
    });
    assert.equal(hover.contents[0].isTrusted, undefined);

    const [handle] = JSON.parse(decodeURIComponent(/\?(.*)\)$/.exec(runs)![1]));
    assert.notEqual(handle, id);
    await commands["spook.showLoggedRuns"](handle);
    const ref = { kind: id.split(".")[0], id };
    assert.deepEqual(h.ran.pop(), [
      "spook.showItemRuns",
      { remote: h.state.remote, ref },
    ]);

    await h.go(line, logger);
    assert.equal(h.located.pop(), id);
  }

  await commands["spook.showLoggedRuns"]("automation.porch_lights");
  assert.deepEqual(h.ran, []);
  for (const logger of ["automation.gone", "script.bedtime", "script.gone"]) {
    const line = headerLine("Error", {
      logger: "homeassistant.components." + logger,
    });
    assert.equal(await h.hover(line, logger), undefined, logger);
    assert.equal(await h.go(line, logger), undefined, logger);
  }
});

test("an entity is what it is everywhere else, when the home has it", async () => {
  const h = host();
  const line = "Setting light.hall and light.gone";
  const texts = textOf(await h.hover(line, "light.hall"));
  assert.match(texts[0], /Hall/);
  assert.match(texts[1], /spook\.entityReferences/);
  await h.go(line, "light.hall");
  assert.deepEqual(h.located, ["light.hall"]);
  assert.equal(await h.hover(line, "light.gone"), undefined);
  assert.equal(await h.go(line, "light.gone"), undefined);
  const [disabled] = textOf(await h.hover("light.attic", "light"));
  assert.match(disabled, /Attic/);
  assert.match(disabled, /Disabled/);

  // The names of one home say nothing about the log of another.
  const other = h.document(line, addresses.otherHome);
  assert.equal(await h.hover(line, "light.hall", other), undefined);
  const restored = h.document(line, addresses.restored);
  assert.equal(await h.hover(line, "light.hall", restored), undefined);
  h.state.remote = undefined;
  assert.equal(await h.hover(line, "light.hall"), undefined);
  assert.equal(await h.go(line, "light.hall"), undefined);
});

test("a path goes to the linked folder, or to the files of the home", async () => {
  const h = host();
  const door = "/packages/door.yaml";
  const inHouse = ["file:///house" + door, 11, 2];
  const onHome = ["spook-config://canal/canal" + door, 11, 2];
  assert.deepEqual(placeOf(await h.go(yaml, "door")), inHouse);
  assert.deepEqual(placeOf(await h.go(custom, "y.py")), [
    "file:///house/custom_components/x/y.py",
    6,
    0,
  ]);
  assert.deepEqual(h.requests, []);

  // A folder without it, like one that leaves out custom integrations.
  h.state.types.delete("file:///house" + door);
  assert.deepEqual(placeOf(await h.go(yaml, "door")), onHome);
  h.state.linked = [];
  assert.deepEqual(placeOf(await h.go(yaml, "door")), onHome);
  const older = h.document(yaml, addresses.older);
  assert.deepEqual(placeOf(await h.go(yaml, "door", older)), onHome);
  const other = h.document(yaml, addresses.otherHome);
  assert.equal(await h.go(yaml, "door", other), undefined);

  h.state.types.clear();
  assert.equal(await h.go(yaml, "door"), undefined);
});

test("a log on disk stays in its folder, and needs no home", async () => {
  const h = host();
  h.state.remote = undefined;
  h.state.folders = [workspaceFolder("house"), workspaceFolder("other")];
  const go = (uri: any) => h.go(yaml, "door", h.document(yaml, uri));
  assert.deepEqual(placeOf(await go(addresses.disk)), [
    "file:///house/packages/door.yaml",
    11,
    2,
  ]);
  // It can be in both, so nobody knows which one this was.
  assert.equal(await go(addresses.loose), undefined);
  h.state.folders.pop();
  assert.ok(await go(addresses.loose));

  // Also with a home, a file on disk never asks that home for a file.
  const connected = host();
  connected.state.types.delete("file:///house/packages/door.yaml");
  const disk = connected.document(yaml, addresses.disk);
  assert.equal(await connected.go(yaml, "door", disk), undefined);
  assert.ok(connected.stats.every((uri) => uri.startsWith("file:")));
});

test("a log of a home stays with that home, and a file on disk stays there", async () => {
  const h = host();
  const [canal, other] = [addresses.home, addresses.otherHome].map((uri) => ({
    ...workspaceFolder(""),
    uri: Uri.joinPath(uri, ".."),
  }));
  const go = (uri: any) => h.go(yaml, "door", h.document(yaml, uri));
  const unknown = Uri.parse("spook-config://gone/gone/home-assistant.log");

  // Open, but not the home that this log is from.
  h.state.linked = [];
  h.state.folders = [other];
  assert.equal(
    (await go(addresses.home)).uri.toString(),
    "spook-config://canal/canal/packages/door.yaml",
  );
  for (const uri of [addresses.otherHome, unknown, addresses.loose])
    assert.equal(await go(uri), undefined, uri.toString());

  h.state.folders = [canal, other];
  h.state.remote = undefined;
  for (const uri of [addresses.home, unknown, addresses.loose])
    assert.equal(await go(uri), undefined, uri.toString());
  assert.deepEqual(
    h.stats.filter((uri) => !uri.startsWith("spook-config://canal/")),
    [],
  );

  h.state.folders.push(workspaceFolder("house"));
  const { uri } = await go(addresses.loose);
  assert.equal(uri.toString(), "file:///house/packages/door.yaml");
});

test("a link never leads out of the folder", async () => {
  for (const [path, type] of [
    ["", FileType.Directory | link],
    ["/packages", FileType.Directory | link],
    ["/packages/door.yaml", FileType.File | link],
    ["/packages/door.yaml", FileType.Directory],
  ] as const) {
    const h = host();
    h.state.remote = undefined;
    h.state.types.set("file:///house" + path, type);
    const disk = h.document(yaml, addresses.disk);
    assert.equal(await h.go(yaml, "door", disk), undefined, path);
  }

  // A folder in this one can belong to another home.
  const h = host();
  const inner = workspaceFolder("house/packages");
  h.state.folders.push(inner);
  const disk = h.document(yaml, addresses.disk);
  assert.equal(await h.go(yaml, "door", disk), undefined);
  assert.deepEqual(h.stats, []);
});

test("the source of Home Assistant is a link, for the log it writes now", async () => {
  const h = host();
  const address =
    "[Show This Line on GitHub](https://github.com/home-assistant/core/blob/2026.12.3/homeassistant/components/x/y.py#L7)";
  for (const uri of [addresses.tab, addresses.home])
    assert.deepEqual(
      textOf(await h.hover(core, "y.py", h.document(core, uri))),
      [address],
    );
  for (const [name, uri] of Object.entries(addresses)) {
    if (name === "tab" || name === "home") continue;
    const hover = await h.hover(core, "y.py", h.document(core, uri));
    assert.equal(hover, undefined, name);
  }
  assert.equal(await h.go(core, "y.py"), undefined);
  const nightly = host("2027.1.0.dev0");
  assert.equal(await nightly.hover(core, "y.py"), undefined);
});

test("nothing without trust, and nothing that came too late", async () => {
  const h = host();
  workspace.isTrusted = false;
  for (const line of [yaml, core, "light.hall"]) {
    const word = line === yaml ? "door" : line === core ? "y.py" : "light";
    const doc = h.document(line);
    assert.equal(await h.hover(line, word, doc), undefined);
    assert.equal(await h.go(line, word, doc), undefined);
    assert.deepEqual(doc.read, []);
  }

  for (const late of ["cancel", "home", "text", "closed", "trust"]) {
    const h = host();
    const doc = h.document(yaml);
    const { stat } = workspace.fs;
    workspace.fs.stat = async (uri: any) => {
      if (late === "cancel") h.token.isCancellationRequested = true;
      if (late === "home") h.state.remote = undefined;
      if (late === "text") doc.version++;
      if (late === "closed") doc.isClosed = true;
      if (late === "trust") workspace.isTrusted = false;
      return stat(uri);
    };
    assert.equal(await h.go(yaml, "door", doc), undefined, late);
  }
});
