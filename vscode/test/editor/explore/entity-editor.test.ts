import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext, QuickPickItem } from "vscode";

import { studioHome } from "../../../src/connection/home.ts";
import type { Remote } from "../../../src/connection/session.ts";
import { sections } from "../../../src/editor/configuration/sections.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, window = {}, env = {}, workspace = {};
  export const Uri = { parse: value => value };
  export const QuickPickItemKind = { Separator: -1 };
  export class Selection {
    constructor(start,end){this.start=start; this.end=end;}
  }
  export const tree = {};
  export const searchHome = () => tree.search();
  export const entityTree = () => tree;
  export const livePages = () => ({ changeHome: idle });
  export const registerGraph = () => graph;
  export const told = [], graph = {changeHome(remote, home){told.push(home ?? "nobody")}, async open(){}};
  export const tellAway = async ({ name }) => { told.push(name) };
  export const picker = {};
  export const pickEntity = (...args) => picker.pick(...args);
  function idle() {}
  export function registerWatch() { return { refreshLinks: idle, update: idle }; }
  export {
    idle as organizeHome, idle as firmwareNavigation, idle as devices,
    idle as browseXray, idle as sourceEntity, idle as registerEntityDrop, idle as registerEntityPaste, idle as registerPasteCommand,
    idle as inspectEntity,
    idle as pickDocumentEntity, idle as pickEntityUse, idle as connectionLost
  };
`);
const { commands, env, workspace, tree, told, window, picker } = await import(
  api
);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode" ||
      (context.parentURL?.endsWith("/explore/entity-editor.ts") &&
        !name.startsWith("../../connection/") &&
        name !== "../../i18n.ts" &&
        name !== "./targets/explain.ts" &&
        name !== "../copilot/chat.ts" &&
        name !== "../too-old.ts" &&
        name !== "../targets/names/place.ts" &&
        name !== "../hover/attribute-link.ts" &&
        name !== "../../protocol/capabilities.ts" &&
        name !== "../../protocol/values.ts" &&
        name !== "../scripts/identities.ts" &&
        name !== "../workspace/ownership.ts" &&
        name !== "../drafts/draft.ts")
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { registerEntities } =
  await import("../../../src/editor/explore/entity-editor.ts");
hooks.deregister();

test("open device registry pages only for current selections on the same home", async () => {
  const calls = new Map<string, (row: unknown) => Promise<void>>();
  commands.registerCommand = (
    id: string,
    run: (row: unknown) => Promise<void>,
  ) => calls.set(id, run);
  const links: string[] = [];
  env.openExternal = (link: string) => {
    links.push(link);
    return true;
  };
  const base = "https://home.test/prefix/";
  const devices = [
    { id: "a".repeat(32) },
    { id: "b".repeat(32), esphome: true },
    { id: "../other" },
  ];
  tree.selectedDevice = (row: unknown) =>
    devices.find((device) => device === row);
  let current: Remote | undefined = { home: base } as Remote;
  registerEntities(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => current,
    async () => undefined,
    {} as Parameters<typeof registerEntities>[3],
  );
  const open = calls.get("spook.openDeviceInHome")!;
  workspace.isTrusted = true;
  for (const device of devices) await open(device);
  await open({ ...devices[0] });
  await open(undefined);
  assert.deepEqual(
    links,
    devices
      .slice(0, 2)
      .map((device) => base + "config/devices/device/" + device.id),
  );

  current = { home: studioHome } as unknown as Remote;
  workspace.getConfiguration = () => ({ get: () => base });
  const revoked = open(devices[0]);
  workspace.isTrusted = false;
  await revoked;
  await open(devices[1]);
  workspace.isTrusted = true;
  const pending = open(devices[0]);
  current = { home: "https://other.test/" } as Remote;
  await pending;
  current = undefined;
  await open(devices[0]);
  assert.equal(links.length, 2);
});

test("while the home is away, rows still copy and the rest says why it waits", async () => {
  const calls = new Map<string, (row: unknown) => Promise<void>>();
  commands.registerCommand = (
    id: string,
    run: (row: unknown) => Promise<void>,
  ) => calls.set(id, run);
  const copied: string[] = [];
  env.clipboard = { writeText: async (id: string) => copied.push(id) };
  window.setStatusBarMessage = () => {};
  tree.selected = (row: unknown) => (row === "row" ? "light.hall" : undefined);
  tree.connect = () => {};
  tree.leaf = () => undefined;
  const remote = { home: "https://home.test/", name: "Home" } as Remote;
  let current: Remote | undefined = remote;
  const entities = registerEntities(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => current,
    async () => undefined,
    { data: () => undefined } as unknown as Parameters<
      typeof registerEntities
    >[3],
  );
  const copy = calls.get("spook.copyEntityId")!;
  const graph = calls.get("spook.xrayGraph")!;
  entities.connect(remote);
  await graph("row");
  told.length = 0;

  current = undefined;
  const { home, name } = remote;
  entities.connect(undefined, undefined, {
    home,
    name,
    since: 0,
    state: "reconnecting",
  });
  await copy("row");
  assert.deepEqual(copied, ["light.hall"]);
  assert.deepEqual(told, [home], "the graph stays, and nothing complains");
  await graph("row");
  assert.deepEqual(told, [home, "Home"]);

  current = { ...remote };
  entities.connect(current);
  assert.deepEqual(told, [home, "Home", home]);

  current = undefined;
  entities.connect();
  assert.equal(told.at(-1), "nobody");
  await copy("row");
  assert.deepEqual(copied, ["light.hall"], "after a goodbye nothing is left");
});

function linked(
  kind: "automation" | "script",
  { stale = false, elsewhere = false } = {},
) {
  const text = [
    ...(kind === "automation"
      ? ["- alias: Before", "  actions: []", "- alias: Evening", "  actions:"]
      : [
          "before:",
          "  sequence: []",
          "evening:",
          "  alias: Evening",
          "  sequence:",
        ]),
    "    - action: light.turn_on",
    "      target:",
    "        area_id: [hall, '{{ private_area }}']",
    "        exclude:",
    "          entity_id: '{{ private_entity }}'",
  ].join("\r\n");
  const section = sections(text, kind)[1];
  const target = text.indexOf("hall");
  const cursor = elsewhere ? text.indexOf("light.turn_on") - 20 : target;
  const calls = new Map<string, (link?: unknown) => Promise<void>>();
  commands.registerCommand = (
    id: string,
    run: (link?: unknown) => Promise<void>,
  ) => calls.set(id, run);
  const requests: unknown[] = [];
  const remote = {
    home: "https://home.test/",
    address: "https://home.test/",
    name: "Home",
    client: {
      async request(type: string, fields: unknown) {
        requests.push({ type, fields });
        return {
          includes: [{ type: "area", id: "hall", entities: ["light.desk"] }],
          excludes: [],
        };
      },
    },
  } as unknown as Remote;
  const messages: string[] = [];
  const rows: QuickPickItem[] = [];
  const revealed: string[] = [];
  const document = {
    uri: {
      scheme: "file",
      path: "/home/" + kind + "s.yaml",
      toString: () => "file:///my%20home/" + kind + "s.yaml",
    },
    version: 3,
    getText: () => text,
    offsetAt: (p: { offset: number }) => p.offset,
    positionAt: (offset: number) => ({
      offset,
      line: text.slice(0, offset).split("\n").length - 1,
    }),
  };
  workspace.isTrusted = true;
  window.activeTextEditor = {
    document,
    selection: { active: document.positionAt(cursor) },
    revealRange({
      start,
      end,
    }: {
      start: { offset: number };
      end: { offset: number };
    }) {
      revealed.push(text.slice(start.offset, end.offset));
    },
  };
  window.visibleTextEditors = [window.activeTextEditor];
  window.showTextDocument = async () => window.activeTextEditor;
  window.showErrorMessage = (message: string) => messages.push(message);
  window.showQuickPick = (items: QuickPickItem[]) => {
    rows.push(...items);
    return items.find((item) => item.label === "Exclude entity");
  };
  let current = true;
  tree.load = async () => {
    if (stale) current = false;
    return { entities: new Map() };
  };
  registerEntities(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => remote,
    async () => ({
      ...section,
      current: () => current,
      documentEntities: () => [],
      data: { inventory: async () => undefined } as unknown as HomeData,
    }),
    {} as Parameters<typeof registerEntities>[3],
  );
  return {
    messages,
    requests,
    rows,
    revealed,
    link: { uri: document.uri.toString(), version: 3, offset: target },
    explain: calls.get("spook.explainTarget")!,
    compare: calls.get("spook.compareTarget")!,
  };
}

for (const kind of ["automation", "script"] as const) {
  test(
    "Showing what a target reaches in a linked " +
      kind +
      " sends only static IDs and reveals templates at file positions",
    async () => {
      const { explain, messages, requests, rows, revealed } = linked(kind);
      await explain();
      assert.deepEqual(messages, []);
      assert.deepEqual(requests, [
        { type: "explain_target", fields: { target: { area_id: ["hall"] } } },
      ]);
      assert.deepEqual(
        rows
          .filter((item) => item.description?.includes("Template"))
          .map((item) => item.description),
        kind === "automation"
          ? ["Template · Line 7", "Template · Line 9"]
          : ["Template · Line 8", "Template · Line 10"],
      );
      assert.doesNotMatch(JSON.stringify(rows), /private_area|private_entity/);
      assert.deepEqual(revealed, ["'{{ private_entity }}'"]);
    },
  );

  test(
    "Compare Target rejects a linked " +
      kind +
      " without contacting Home Assistant",
    async () => {
      const h = linked(kind);
      await h.compare();
      assert.match(h.messages.join(" "), /managed/i);
      assert.deepEqual(h.requests, []);
      assert.deepEqual(h.rows, []);
    },
  );

  test(
    "Showing what a target reaches stops if the linked " +
      kind +
      " changes while loading entities",
    async () => {
      const h = linked(kind, { stale: true });
      await h.explain();
      assert.deepEqual(h.messages, []);
      assert.deepEqual(h.requests, []);
      assert.deepEqual(h.rows, []);
      assert.deepEqual(h.revealed, []);
    },
  );
}

test("a link in a hover is about its own line, wherever the cursor is", async () => {
  const { uri } = linked("automation").link;
  // This is how VS Code hands over a path with a space in it.
  for (const written of [uri, decodeURIComponent(uri)]) {
    const h = linked("automation", { elsewhere: true });
    await h.explain({ ...h.link, uri: written });
    assert.deepEqual(h.messages, []);
    assert.deepEqual(h.requests, [
      { type: "explain_target", fields: { target: { area_id: ["hall"] } } },
    ]);
  }
});

test("a link to text that changed does not turn to the line of the cursor", async () => {
  const h = linked("automation");
  await h.explain({ ...h.link, version: 2 });
  assert.deepEqual([h.messages, h.requests], [[], []]);
});

test("Search Home Assistant opens the clicked device only on the originating home", async () => {
  const calls = new Map<string, () => Promise<void>>();
  commands.registerCommand = (id: string, run: () => Promise<void>) =>
    calls.set(id, run);
  const links: string[] = [];
  env.openExternal = (link: string) => {
    links.push(link);
    return true;
  };
  const home = "https://home.test/prefix/";
  let current = { home } as Remote;
  workspace.isTrusted = true;
  const device = "c".repeat(32);
  tree.load = async () => ({ entities: new Map() });
  tree.search = async () => ({ action: "openDevice", device });
  registerEntities(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => current,
    async () => undefined,
    { hasFolders: () => false } as Parameters<typeof registerEntities>[3],
  );
  const find = calls.get("spook.findHome")!;
  await find();
  workspace.isTrusted = false;
  await find();
  workspace.isTrusted = true;
  tree.search = async () => {
    current = { home: "https://other.test/" } as Remote;
    return { action: "openDevice", device };
  };
  await find();
  assert.deepEqual(links, [home + "config/devices/device/" + device]);
});

test("Open Definition respects ownership, renamed scripts and changes of home", async () => {
  const calls = new Map<string, () => Promise<void>>();
  commands.registerCommand = (id: string, run: () => Promise<void>) =>
    calls.set(id, run);
  workspace.isTrusted = true;
  let id = "automation.renamed";
  let owner = "file";
  let change = false;
  let linked = true;
  let reads = 0;
  const opened: string[] = [];
  const remote = {
    home: "https://home.test/",
    address: "https://home.test/",
    client: {
      result: { capabilities: ["editor.ownership"] },
      async request(type: string) {
        reads++;
        assert.equal(type, "spook/editor/ownership");
        if (change) current = undefined;
        return [
          {
            entity_id: id,
            ownership: owner,
            ...(id.startsWith("script.") && { script_key: "key" }),
          },
        ];
      },
    },
  } as unknown as Remote;
  let current: Remote | undefined = remote;
  tree.selected = () => id;
  tree.leaf = () => ({ source: "managed" });
  registerEntities(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => current,
    async () => undefined,
    {
      hasFolders: () => linked,
      async openDefinition(home: Remote, entity: string, action?: string) {
        assert.equal(home, remote);
        opened.push(["local", entity, action].filter(Boolean).join(" "));
      },
      async open(home: Remote, ref: { id: string }) {
        assert.equal(home, remote);
        opened.push("managed " + ref.id);
      },
    } as unknown as Parameters<typeof registerEntities>[3],
  );
  const open = calls.get("spook.openEntityDefinition")!;
  await open();
  owner = "managed";
  await open();
  linked = false;
  await open();
  assert.equal(reads, 2);
  linked = true;
  owner = "file";
  change = true;
  await open();
  assert.equal(reads, 3);
  assert.deepEqual(opened, ["local " + id, "managed " + id, "managed " + id]);

  current = remote;
  change = false;
  id = "script.new_title";
  opened.length = 0;
  await open();
  owner = "managed";
  await open();
  owner = "file";
  change = true;
  await open();
  assert.deepEqual(opened, [
    "local script.new_title script.key",
    "managed script.new_title",
  ]);
});

const draft = {
  document: { uri: "draft", offsetAt: () => 0 },
  selection: {},
};
function asking(capabilities = ["entity.why", "automation.why_not"]) {
  const calls = new Map<string, (...args: unknown[]) => Promise<void>>();
  commands.registerCommand = (
    id: string,
    run: (...args: unknown[]) => Promise<void>,
  ) => calls.set(id, run);
  const entities = new Map(
    ["light.hall", "automation.hall", "automation.other"].map((id) => [
      id,
      { id, name: "Name of " + id },
    ]),
  );
  tree.selected = (row: unknown) => (row === "row" ? "light.hall" : undefined);
  tree.leaf = (id: string) => entities.get(id);
  tree.load = async () => ({ entities });
  window.activeTextEditor = undefined;
  const wrong: string[] = [];
  window.showErrorMessage = (message: string) => wrong.push(message);
  const offered: string[][] = [];
  picker.pick = async (_name: string, leaves: Iterable<{ id: string }>) => {
    offered.push([...leaves].map(({ id }) => id));
    return undefined;
  };
  const asked: string[] = [];
  const remote = {
    home: "https://home.test/",
    address: "https://home.test/",
    client: { result: { capabilities } },
  } as unknown as Remote;
  const data = {
    attributeLinks: new Map([["handle", "automation.hall"]]),
  } as unknown as HomeData;
  registerEntities(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => remote,
    async () => undefined,
    {
      data: () => data,
      automation: (uri: unknown) =>
        uri === "draft" ? "automation.hall" : undefined,
      why: (_: Remote, id: string, leaf?: { name: string }) =>
        asked.push("why " + id + ", " + leaf?.name),
      whyNot: (_: Remote, id: string) => asked.push("why not " + id),
    } as unknown as Parameters<typeof registerEntities>[3],
  );
  return {
    asked,
    offered,
    wrong,
    why: (...args: unknown[]) => calls.get("spook.whyState")!(...args),
    whyNot: (...args: unknown[]) => calls.get("spook.whyNotRun")!(...args),
  };
}

test("why is asked about the row or the hover it came from", async () => {
  const h = asking();
  await h.why("row");
  await h.why("handle");
  await h.whyNot({ home: "", ref: { id: "automation.other" } });
  await h.whyNot("handle");
  assert.deepEqual(h.asked, [
    "why light.hall, Name of light.hall",
    "why automation.hall, Name of automation.hall",
    "why not automation.other",
    "why not automation.hall",
  ]);
  assert.deepEqual(h.offered, []);
});

test("a hover or row that is gone asks nothing, and never something else", async () => {
  const h = asking();
  window.activeTextEditor = draft;
  await h.why("an old handle");
  await h.whyNot({ ref: { id: "../other" } });
  await h.whyNot(null);
  assert.deepEqual([h.asked, h.offered, h.wrong], [[], [], []]);
});

test("from the palette, an open automation is the one that is asked about", async () => {
  const h = asking();
  await h.whyNot();
  assert.deepEqual(h.offered, [["automation.hall", "automation.other"]]);
  await h.why();
  assert.equal(h.offered[1].length, 3, "any entity can be asked about");
  window.activeTextEditor = draft;
  await h.whyNot();
  assert.deepEqual(h.asked, ["why not automation.hall"]);
  assert.equal(h.offered.length, 2);
});

test("a Spook that cannot answer says it needs a newer one", async () => {
  const h = asking([]);
  await h.why("row");
  await h.whyNot("handle");
  assert.deepEqual(h.wrong, [
    "This needs a newer Spook in Home Assistant: finding out why an entity changed.",
    "This needs a newer Spook in Home Assistant: finding out why an automation did not run.",
  ]);
  assert.deepEqual(h.asked, []);
});
