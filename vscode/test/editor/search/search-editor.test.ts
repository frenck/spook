import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { QuickPickItem, QuickPickOptions } from "vscode";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export const commands={registerCommand(name,handler){this[name]=handler}};
 export const languages={registerReferenceProvider(selector,provider){
   if(selector.scheme==="spook") this.provider=provider;
   else this.linkedProvider=provider;
 }};
 export const FileSystemError={},Uri={};
 export class Range {}
 export class Location {constructor(uri,range){this.uri=uri;this.range=range}}
 export const ProgressLocation={Window:1},QuickPickItemKind={Separator:-1};
 export const window={withProgress:(_,run)=>run()};
 export const workspace={textDocuments:[],isTrusted:true};
`);
const { commands, languages, window, workspace } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerSearch } =
  await import("../../../src/editor/search/search-editor.ts");
hooks.deregister();

const id = "light.hall";
const location = {
  uri: "file:///home/scripts.yaml",
  range: { start: { line: 6, character: 10 }, end: { line: 6, character: 20 } },
};
function host(id = "light.hall") {
  workspace.isTrusted = true;
  window.activeTextEditor = undefined;
  const state = {
    askHome: undefined as boolean | undefined,
    queries: [] as string[],
    searchRequests: [] as object[],
    registry: undefined as
      | {
          entity: (key: string) => string | undefined;
          action: (id: string) => string | undefined;
        }
      | undefined,
    catalogReads: 0,
    blueprintInput: false,
    blueprintEntities: [] as { id: string; start: number }[],
    afterSearch: () => {},
    linked: true,
    text: id,
    managedFailure: false,
    folderRequests: [] as object[],
    // What the home found in its configuration folder.
    folder: {} as object,
    extra: [] as unknown[],
    blueprintCalls: [] as string[],
    impactCalls: [] as unknown[],
    impactLimit: undefined as number | undefined,
    afterBlueprints: () => {},
    rows: [] as QuickPickItem[],
    choice: "scripts.yaml",
    afterRead: () => {},
    afterPick: () => {},
    afterOpen: () => {},
    afterCatalog: () => {},
    catalog: [id],
    catalogFailure: false,
  };
  workspace.getConfiguration = (section: string) => ({
    get(key: string, fallback: boolean) {
      assert.equal(section + "." + key, "spook.checks.askHome");
      assert.equal(fallback, true);
      return state.askHome ?? fallback;
    },
  });
  const linkedDoc = {
    uri: { scheme: "file", toString: () => location.uri },
    version: 1,
    offsetAt: (offset: number) => offset,
  };
  const local: unknown[] = [];
  const requests: string[] = [];
  const inspected: unknown[] = [];
  const shown: unknown[] = [];
  const opened: unknown[] = [];
  const messages: string[] = [];
  const titles: string[] = [];
  const labels: string[] = [];
  const remote = {
    home: "https://house.test/",
    address: "https://house.test/",
    name: "House",
    client: {
      result: { capabilities: ["editor.search", "xray.browse"] },
      async request(
        type: string,
        args: { query?: string; entity_id?: string },
      ) {
        if (args?.query) state.queries.push(args.query);
        requests.push(type);
        if (type === "spook/xray/impact")
          return {
            thing: { entity_id: args.entity_id },
            uses: {
              dashboard: [
                {
                  id: "hall-main",
                  name: "Hall",
                  roles: ["shows"],
                  entities: [id],
                },
              ],
            },
          };
        if (type === "spook/editor/folder_search") {
          state.folderRequests.push(args);
          return state.folder;
        }
        if (type !== "spook/editor/search" || state.managedFailure)
          throw new Error("offline");
        state.searchRequests.push(args);
        state.afterSearch();
        return {
          files: [
            ...state.extra,
            {
              kind: "script",
              id: "script.wake",
              key: "wake",
              revision: "one",
              config: {
                sequence: [
                  { action: "light.turn_on", target: { entity_id: id } },
                ],
              },
            },
          ],
          truncated: false,
        };
      },
    },
  };
  let current = remote;
  const switchHome = () => {
    current = { ...remote, home: "https://other.test/" };
  };
  const node = { id };
  const doc = {
    getText(range: unknown) {
      assert.equal(range, location.range);
      return state.text;
    },
  };
  workspace.openTextDocument = async (uri: unknown) => {
    opened.push(uri);
    state.afterOpen();
    return doc;
  };
  window.showTextDocument = (document: unknown, options: unknown) =>
    shown.push([document, options]);
  window.showInformationMessage = (message: string) => messages.push(message);
  window.showWarningMessage = (message: string) => {
    messages.push(message);
  };
  window.showErrorMessage = (message: string) => assert.fail(message);
  window.showQuickPick = (
    items: QuickPickItem[],
    options: QuickPickOptions,
  ) => {
    state.rows = items;
    titles.push(options.title!);
    labels.push(...items.map((item) => item.label));
    state.afterPick();
    return items.find((item) => item.label === state.choice);
  };
  const managedDoc = {
    uri: { scheme: "spook" },
    version: 1,
    getText: () =>
      "use_blueprint:\n  path: test/demo.yaml\n  input:\n    entity_id: " +
      id +
      "\n",
    offsetAt: (offset: number) => offset,
  };
  const draft = { home: remote.home, kind: "automation" };
  const input = {
    id: undefined as string | undefined,
    current: true,
    onResolve: () => {},
    onInput: () => {},
    cancelled: false,
  };
  const sources = {
    homeData: () => ({
      supportsScriptIdentities: true,
      scripts: async () => state.registry,
    }),
    async blueprints(kind: string) {
      state.blueprintCalls.push(kind);
      state.afterBlueprints();
      return [
        {
          path: "test/demo.yaml",
          inputs: [
            { id: "lamp", selector: { entity: {} } },
            { id: "room", selector: { target: {} } },
            { id: "entity_id", selector: { text: {} } },
          ],
        },
      ];
    },
    async resolve() {
      input.onResolve();
      return { data: {}, current: () => input.current };
    },
    async inputEntity() {
      input.onInput();
      return input.id;
    },
    files: { copies: async () => [] },
    fileOf: (path: string) => "spook-config:/" + path,
    linked: {
      async at() {
        return {
          data: {},
          start: 10,
          blueprintInput: state.blueprintInput,
          blueprintEntities: () => state.blueprintEntities,
          documentEntities: () => [{ id, start: 14 }],
          current: () => state.linked,
        };
      },
      async references(home: unknown, candidate: string) {
        local.push([home, candidate]);
      },
      async collectReferences() {
        state.afterRead();
        return {
          hits: [
            { folder: "Home", path: "scripts.yaml", location, role: "Action" },
          ],
          truncated: false,
          current: () => state.linked,
        };
      },
    },
    impact(
      _remote: unknown,
      requested: string,
      hits: unknown[],
      linked: boolean,
    ) {
      state.impactCalls.push([requested, hits.length, linked]);
      return hits
        .slice(0, state.impactLimit ?? hits.length)
        .map((_, index) => ({
          uri: "file:///impact",
          range: { start: index, end: index },
        }));
    },
    selected: (value: unknown) => (value === node ? id : undefined),
    inspect: async (...args: unknown[]) => {
      inspected.push(args);
    },
  };
  const args = [
    { subscriptions: [], globalState: { get: () => [] } },
    () => current,
    (uri: unknown) => (uri === managedDoc.uri ? draft : undefined),
    async () => {
      state.catalogReads++;
      state.afterCatalog();
      if (state.catalogFailure) throw new Error("Offline");
      return state.catalog.map((id) => ({ id, state: "on" }));
    },
    async () => managedDoc.uri,
    sources,
  ] as unknown as Parameters<typeof registerSearch>;
  const { findUses } = registerSearch(...args);
  return {
    findUses,
    drop() {
      current = undefined as unknown as typeof current;
    },
    state,
    remote,
    switchHome,
    inspected,
    opened,
    shown,
    messages,
    titles,
    labels,
    doc,
    local,
    requests,
    input,
    managedDoc,
    linkedDoc,
    runLinked: () =>
      languages.linkedProvider.provideReferences(
        linkedDoc,
        16,
        {},
        {
          get isCancellationRequested() {
            return input.cancelled;
          },
        },
      ),
    runManaged: (provider: boolean) => {
      const active = managedDoc.getText().indexOf(id) + 2;
      window.activeTextEditor = { document: managedDoc, selection: { active } };
      return provider
        ? languages.provider.provideReferences(
            managedDoc,
            active,
            {},
            {
              get isCancellationRequested() {
                return input.cancelled;
              },
            },
          )
        : commands["spook.entityReferences"]();
    },
    runFromEditor: () => {
      window.activeTextEditor = {
        document: { uri: location.uri, offsetAt: (offset: number) => offset },
        selection: { active: 16 },
      };
      return commands["spook.entityReferences"]();
    },
    run: () => commands["spook.entityReferences"](node),
  };
}

test("unified references reveal a linked selection only while both its source and text still match", async () => {
  const h = host();
  await h.run();
  assert.deepEqual(h.opened, [location.uri]);
  assert.deepEqual(h.shown, [
    [h.doc, { preview: false, selection: location.range }],
  ]);
  assert.ok(h.labels.includes("script.wake"));
  assert.ok(h.labels.includes("Hall"));
  assert.doesNotMatch(h.titles[0], /Partial/);
  for (const when of ["picker", "opening", "text"]) {
    const stale = host();
    if (when === "picker")
      stale.state.afterPick = () => {
        stale.state.linked = false;
      };
    if (when === "opening")
      stale.state.afterOpen = () => {
        stale.state.linked = false;
      };
    if (when === "text") stale.state.text = "light.room";
    await stale.run();
    assert.equal(stale.opened.length, when === "picker" ? 0 : 1);
    assert.deepEqual(stale.shown, []);
    assert.match(stale.messages[0], /changed/i);
  }
});

test("X-ray selection inspects its destination even when other sources are incomplete", async () => {
  const h = host();
  h.state.choice = "Hall";
  h.state.managedFailure = true;
  h.state.linked = false;
  await h.run();
  assert.match(h.titles[0], /Partial/);
  assert.ok(!h.labels.includes("scripts.yaml"));
  assert.ok(!h.labels.includes("script.wake"));
  assert.deepEqual(h.inspected, [[h.remote, "hall-main", "dashboard"]]);
  assert.deepEqual(h.opened, []);
});

test("a home switch discards late results, picker choices and linked document opens", async () => {
  for (const phase of ["afterRead", "afterPick", "afterOpen"] as const) {
    const h = host();
    h.state[phase] = h.switchHome;
    if (phase === "afterPick") h.state.choice = "Hall";
    await h.run();
    assert.equal(h.titles.length, phase === "afterRead" ? 0 : 1);
    assert.equal(h.opened.length, phase === "afterOpen" ? 1 : 0);
    assert.deepEqual(h.inspected, []);
    assert.deepEqual(h.shown, []);
    assert.deepEqual(h.messages, []);
  }
});

test("linked IDs missing from the current catalog stay in the local reference picker", async () => {
  for (const failed of [false, true]) {
    const h = host();
    h.state.catalog = ["light.other"];
    h.state.catalogFailure = failed;
    await h.runFromEditor();
    assert.deepEqual(h.local, [[h.remote, id]]);
    assert.deepEqual(h.requests, []);
    assert.deepEqual(h.titles, []);
    assert.deepEqual(h.inspected, []);
  }
});

test("a known linked ID keeps the combined managed, linked and X-ray results", async () => {
  const h = host();
  await h.runFromEditor();
  assert.deepEqual(h.local, []);
  assert.ok(h.labels.includes("Linked YAML"));
  assert.ok(h.labels.includes("Managed YAML"));
  assert.ok(h.labels.includes("X-ray"));
});

test("a late catalog cannot search from an obsolete linked selection", async () => {
  for (const change of ["home", "source", "trust", "editor", "cursor"]) {
    const h = host();
    h.state.catalog = [];
    h.state.afterCatalog = () => {
      if (change === "home") h.switchHome();
      if (change === "source") h.state.linked = false;
      if (change === "trust") workspace.isTrusted = false;
      if (change === "editor") window.activeTextEditor = undefined;
      if (change === "cursor") window.activeTextEditor.selection.active = 0;
    };
    await h.runFromEditor();
    assert.deepEqual(h.local, [], change);
    assert.deepEqual(h.requests, [], change);
    assert.deepEqual(h.titles, [], change);
  }
});

test("managed searches trust the blueprint selector even for an input named entity_id", async () => {
  for (const provider of [true, false]) {
    const text = host();
    await text.runManaged(provider);
    assert.deepEqual(text.requests, []);
    if (!provider) assert.match(text.titles[0], /Find where an entity is used/);

    const entity = host();
    entity.input.id = id;
    await entity.runManaged(provider);
    assert.ok(entity.requests.includes("spook/editor/search"));

    const ordinary = host();
    ordinary.managedDoc.getText = () => "entity_id: " + id;
    ordinary.input.onInput = () => assert.fail("unexpected blueprint lookup");
    await ordinary.runManaged(provider);
    assert.ok(ordinary.requests.includes("spook/editor/search"));
  }
});

test("stale managed inputs never reach search or the entity picker", async () => {
  for (const provider of [true, false]) {
    for (const change of ["home", "source", "document", "trust", "cursor"]) {
      const h = host();
      h.input.id = id;
      h.input.onInput = () => {
        if (change === "home") h.switchHome();
        if (change === "source") h.input.current = false;
        if (change === "document") h.managedDoc.version++;
        if (change === "trust") workspace.isTrusted = false;
        if (change === "cursor") {
          if (provider) h.input.cancelled = true;
          else window.activeTextEditor.selection.active = 0;
        }
      };
      await h.runManaged(provider);
      assert.deepEqual(h.requests, [], change);
      assert.deepEqual(h.titles, [], change);
    }
    const h = host();
    h.input.onResolve = h.switchHome;
    let called = false;
    h.input.onInput = () => {
      called = true;
    };
    await h.runManaged(provider);
    assert.equal(called, false);
    assert.deepEqual(h.requests, []);
  }
});

function blueprintFile(kind: string, key: string) {
  return {
    kind,
    key,
    id: kind + "." + key,
    revision: "one",
    config: {
      use_blueprint: {
        path: "test/demo.yaml",
        input: { lamp: id, room: { entity_id: [id] }, entity_id: id },
      },
    },
  };
}

test("reference labels distinguish managed blueprint entity and target inputs from text, loading each kind once", async () => {
  const ordinary = host();
  await ordinary.run();
  assert.deepEqual(ordinary.state.blueprintCalls, []);

  const h = host();
  h.state.extra = [
    blueprintFile("automation", "first"),
    blueprintFile("automation", "second"),
    blueprintFile("script", "third"),
  ];
  await h.run();
  assert.deepEqual(h.state.blueprintCalls.sort(), ["automation", "script"]);
  for (const label of [
    "automation.first",
    "automation.second",
    "script.third",
  ]) {
    assert.deepEqual(
      h.state.rows
        .filter((row) => row.label === label)
        .map((row) => row.description?.split(" · ")[0]),
      ["Blueprint input", "Blueprint input", "Mention"],
    );
  }
});

test("failed blueprint metadata keeps mentions and stale metadata never opens a picker", async () => {
  const h = host();
  h.state.extra = [blueprintFile("script", "other")];
  h.state.afterBlueprints = () => {
    throw new Error("offline");
  };
  await h.run();
  const rows = h.state.rows.filter((row) => row.label === "script.other");
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row) => row.description?.startsWith("Mention")));

  const stale = host();
  stale.state.extra = h.state.extra;
  stale.state.afterBlueprints = stale.switchHome;
  await stale.run();
  assert.deepEqual(stale.titles, []);
});

test("linked Find All References adds managed and X-ray impact locations by default", async () => {
  const h = host();
  let collected = false;
  h.state.afterRead = () => {
    collected = true;
  };
  const references = await h.runLinked();
  assert.equal(references?.length, 2);
  assert.equal(references[0].uri, h.managedDoc.uri);
  assert.equal(references[1].uri, "file:///impact");
  assert.deepEqual([...h.requests].sort(), [
    "spook/editor/search",
    "spook/xray/impact",
  ]);
  // Linked origin: the impact report belongs to the linked file.
  assert.deepEqual(h.state.impactCalls, [[id, 1, true]]);
  assert.equal(collected, false);
  assert.deepEqual(h.local, []);
  assert.deepEqual(h.titles, []);
  assert.deepEqual(h.messages, []);
});

test("managed Find All References flags impact as not linked and keeps X-ray behind trust and capability", async () => {
  const managed = host();
  managed.managedDoc.getText = () => "entity_id: " + id;
  await managed.runManaged(true);
  assert.deepEqual(managed.state.impactCalls, [[id, 1, false]]);

  const untrusted = host();
  untrusted.managedDoc.getText = () => "entity_id: " + id;
  workspace.isTrusted = false;
  await untrusted.runManaged(true);
  assert.deepEqual(untrusted.state.impactCalls, []);
  assert.ok(!untrusted.requests.includes("spook/xray/impact"));

  const unsupported = host();
  unsupported.managedDoc.getText = () => "entity_id: " + id;
  unsupported.remote.client.result.capabilities = ["editor.search"];
  await unsupported.runManaged(true);
  assert.deepEqual(unsupported.state.impactCalls, []);
  assert.ok(!unsupported.requests.includes("spook/xray/impact"));
});

test("Find All References reports partial results when impact returns fewer locations than hits", async () => {
  const h = host();
  h.managedDoc.getText = () => "entity_id: " + id;
  h.state.impactLimit = 0;
  const references = await h.runManaged(true);
  const impact = references?.filter(
    (hit: { uri: unknown }) => hit.uri === "file:///impact",
  );
  assert.deepEqual(impact, []);
  assert.deepEqual(h.messages, [
    "Only some matching Home Assistant references are shown.",
  ]);
});

test("linked provider skips network reads when the home is not asked and without trust", async () => {
  for (const mode of ["disabled", "untrusted", "cancelled", "managed"]) {
    const h = host();
    if (mode === "disabled") h.state.askHome = false;
    if (mode === "untrusted") workspace.isTrusted = false;
    if (mode === "cancelled") h.input.cancelled = true;
    if (mode === "managed") h.linkedDoc.uri.scheme = "spook";
    assert.deepEqual((await h.runLinked()) ?? [], [], mode);
    assert.equal(h.state.catalogReads, 0, mode);
    assert.deepEqual(h.requests, [], mode);
  }
});

test("linked provider never searches for unrecognized IDs or from stale catalog reads", async () => {
  for (const change of [
    "unknown",
    "offline",
    "opt-out",
    "source",
    "home",
    "cancelled",
    "version",
    "trust",
  ]) {
    const h = host();
    if (change === "unknown") h.state.catalog = ["light.other"];
    if (change === "offline") h.state.catalogFailure = true;
    h.state.afterCatalog = () => {
      if (change === "opt-out") h.state.askHome = false;
      if (change === "source") h.state.linked = false;
      if (change === "home") h.switchHome();
      if (change === "cancelled") h.input.cancelled = true;
      if (change === "version") h.linkedDoc.version++;
      if (change === "trust") workspace.isTrusted = false;
    };
    assert.deepEqual((await h.runLinked()) ?? [], [], change);
    assert.equal(h.state.catalogReads, 1, change);
    assert.deepEqual(h.requests, [], change);
    assert.deepEqual(h.local, [], change);
    assert.deepEqual(h.titles, [], change);
  }
});

test("linked provider drops managed results if the link or document changes during search", async () => {
  for (const change of ["source", "version"]) {
    const h = host();
    h.state.afterSearch = () => {
      if (change === "source") h.state.linked = false;
      else h.linkedDoc.version++;
    };
    assert.deepEqual((await h.runLinked()) ?? [], [], change);
    assert.deepEqual(
      [...h.requests].sort(),
      ["spook/editor/search", "spook/xray/impact"],
      change,
    );
  }
});

test("linked blueprint lookups require a selector-confirmed entity at the cursor", async () => {
  for (const start of [undefined, 28, 14]) {
    const h = host();
    h.state.blueprintInput = true;
    // The ordinary document index reports this ID even for a text input.
    if (start !== undefined) h.state.blueprintEntities.push({ id, start });
    const references = (await h.runLinked()) ?? [];
    if (start === 14) {
      assert.equal(references.length, 2);
      assert.equal(references[0].uri, h.managedDoc.uri);
      assert.deepEqual([...h.requests].sort(), [
        "spook/editor/search",
        "spook/xray/impact",
      ]);
    } else {
      assert.deepEqual(references, []);
      assert.deepEqual(h.requests, []);
    }
  }
});

test("managed script action searches use both spellings and discard changes in ownership", async () => {
  for (const stale of [false, true]) {
    const h = host("script.receiver");
    h.managedDoc.getText = () => "actions:\n  - action: script.receiver\n";
    h.state.registry = {
      entity: (key) =>
        key === "script.receiver" ? "script.renamed" : undefined,
      action: (id) => (id === "script.renamed" ? "script.receiver" : undefined),
    };
    h.state.extra = [
      {
        kind: "automation",
        id: "automation.caller",
        key: "caller",
        revision: "two",
        config: { actions: [{ action: "script.receiver" }] },
      },
    ];
    if (stale)
      h.state.afterSearch = () => {
        h.state.registry = undefined;
      };
    const locations = await h.runManaged(true);
    assert.deepEqual(h.state.queries, ["script.renamed", "script.receiver"]);
    assert.deepEqual(
      locations?.map((hit: { uri: unknown }) => hit.uri),
      stale ? undefined : [h.managedDoc.uri, location.uri],
    );
  }
});

test("managed search only advertises scenes when it requests them from a capable home", async () => {
  for (const supported of [false, true]) {
    const { state, remote } = host();
    if (supported)
      remote.client.result.capabilities.push("editor.search_scenes");
    window.showInputBox = ({
      prompt,
      title,
    }: {
      prompt: string;
      title: string;
    }) => {
      assert.equal(title, "Search Text in Home Files · House");
      assert.equal(prompt.includes("scenes"), supported);
      return "wake";
    };
    await commands["spook.searchHome"]();
    assert.deepEqual(state.searchRequests, [
      supported ? { query: "wake", include_scenes: true } : { query: "wake" },
    ]);
  }
});

test("a lost connection is not the same as no references", async () => {
  const h = host();
  h.state.afterRead = h.drop;
  await h.run();
  assert.deepEqual(h.messages, [
    "Spook stopped looking: House is no longer connected.",
  ]);
  assert.deepEqual(h.titles, []);
});

test("Find Uses offers to search again when the saved YAML could not be read", async () => {
  const h = host();
  h.state.managedFailure = true;
  const remote = h.remote as unknown as Parameters<typeof h.findUses>[0];
  window.showWarningMessage = (message: string, button: string) => {
    h.messages.push(message);
    h.state.managedFailure = false;
    return button;
  };
  await h.findUses(remote, { kind: "automation", id: "automation.other" });
  assert.deepEqual(h.messages, [
    "Spook could not read all saved YAML on House.",
    "No matches in managed YAML on House.",
  ]);
});

test("Find All References never reports silence for what it could not read", async () => {
  const h = host();
  h.state.managedFailure = true;
  h.state.linked = false;
  h.state.impactLimit = 0;
  h.managedDoc.getText = () => "entity_id: " + id;
  const locations = await h.runManaged(true);
  assert.deepEqual(locations, []);
  assert.match(h.messages[0], /Not read: linked files, managed YAML/);
});

test("a linked file says it as well when its home could not be searched", async () => {
  const h = host();
  h.state.impactCalls.push = () => {
    throw new Error("Something nobody thought of");
  };
  assert.equal(await h.runLinked(), undefined);
  assert.deepEqual(h.messages, [
    "Could not check references in Home Assistant.",
  ]);
});

// Searches for "wake", with this in the configuration folder.
async function searchFolder(folder: object, choices: string[] = []) {
  const h = host();
  h.remote.client.result.capabilities.push("editor.folder");
  h.state.folder = folder;
  h.doc.getText = () => "wake";
  window.showInputBox = async () => "wake";
  const picks: QuickPickItem[][] = [];
  window.showQuickPick = (items: QuickPickItem[]) => {
    picks.push(items);
    const choice = choices.shift();
    return items.find(({ label }) => label === choice);
  };
  await commands["spook.searchHome"]();
  return { ...h, picks };
}
const match = {
  path: "packages/hall.yaml",
  line: 3,
  start: 2,
  end: 6,
  preview: "wake: true",
};
const found = { matches: [match], cut: false, unread: 0 };

test("a text search also covers the configuration folder, and opens what it found", async () => {
  const h = await searchFolder(found, ["wake: true"]);
  assert.deepEqual(h.state.folderRequests, [{ query: "wake" }]);
  assert.deepEqual(
    h.picks[0].slice(-4).map(({ label, description }) => [label, description]),
    [
      ["packages/hall.yaml", undefined],
      ["wake: true", "packages/hall.yaml · 4"],
      ["This Search", undefined],
      ["$(filter) Leave Out custom_components, www", undefined],
    ],
  );
  assert.deepEqual(h.opened, ["spook-config:/packages/hall.yaml"]);
});

test("somebody can leave out the folders with what others wrote, and says so in the answer", async () => {
  const h = await searchFolder(found, [
    "$(filter) Leave Out custom_components, www",
    "$(filter) Search custom_components, www Too",
  ]);
  assert.deepEqual(h.state.folderRequests, [
    { query: "wake" },
    { query: "wake", skip: ["custom_components", "www"] },
    { query: "wake" },
  ]);
  assert.match(h.picks[1].at(-1)!.detail!, /Not searched: custom_components/);
});

test("a search that did not see everything never says there is nothing", async () => {
  const cut = await searchFolder({ matches: [], cut: true, unread: 2 });
  assert.deepEqual(cut.messages, [
    "Nothing found in what Spook could read. There can be more in the configuration folder. 2 files are too large to search, or could not be read.",
  ]);

  const failed = await searchFolder({ refused: "busy" });
  assert.deepEqual(failed.messages, [
    "Nothing found in what Spook could read. Spook could not search the configuration folder of House.",
  ]);
});
