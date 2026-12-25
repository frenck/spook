import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext, TextDocument } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";
import {
  type DocumentKind,
  Draft,
  parseDraft,
} from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={}, window={}, workspace={}, FileSystemError={};
  export class Selection {constructor(start,end){this.start=start;this.end=end}}
`);
const { commands, window } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { registerCreation } =
  await import("../../../src/editor/drafts/create-editor.ts");
hooks.deregister();

const kinds = ["automation", "script", "dashboard"] as const;
const home = "https://example.test/";
function fixture(
  connected = true,
  categories = false,
  scene?: Parameters<typeof registerCreation>[4],
) {
  window.activeTextEditor = undefined;
  const destinations: unknown[][] = [];
  const handlers = new Map<string, (source?: unknown) => Promise<void>>();
  const effects: string[] = [];
  const drafts: Draft[] = [];
  const messages: string[] = [];
  let selections = 0;
  const opened: {
    doc: TextDocument;
    selection: { start: number; end: number };
    preview: boolean;
  }[] = [];
  const remote = {
    home,
    address: home,
    client: {
      result: {
        capabilities: [
          ...(categories ? ["editor.change_category"] : []),
          ...kinds.flatMap((kind) =>
            ["create", "open", "save"].map((op) => kind + "." + op),
          ),
        ],
      },
      request(type: string, { domain }: { domain: string }) {
        effects.push(type);
        return {
          "test/hall.yaml": { metadata: { domain, name: "Hall", input: {} } },
        };
      },
    },
  } as unknown as Remote;
  let active = connected ? remote : undefined;
  commands.registerCommand = (name: string, handler: () => Promise<void>) =>
    handlers.set(name, handler);
  window.setStatusBarMessage = window.showInformationMessage = (
    message: string,
  ) => messages.push(message);
  window.showInputBox = () => {
    effects.push("input");
  };
  window.showQuickPick = (items: unknown[]) => {
    effects.push("picker");
    return items[0];
  };
  window.showWarningMessage = () => effects.push("confirmation");
  window.showErrorMessage = (message: string) => effects.push(message);
  window.showTextDocument = (
    doc: TextDocument,
    options: Omit<(typeof opened)[number], "doc">,
  ) => opened.push({ ...options, doc });
  const duplicate = registerCreation(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => active,
    async () => {
      selections++;
      return remote;
    },
    async (home, kind, text, label, ...destination) => {
      destinations.push(destination);
      assert.ok(label);
      drafts.push(
        new Draft(
          home,
          { kind, id: label },
          { key: "new:local", snapshot: { text, revision: "" } },
        ),
      );
      return {
        getText: () => text,
        positionAt: (offset: number) => offset,
      } as unknown as TextDocument;
    },
    scene,
  );
  return {
    run: (id: string, source?: unknown) => handlers.get("spook." + id)!(source),
    duplicate,
    messages,
    selections: () => selections,
    destinations,
    remote,
    drafts,
    opened,
    effects,
    switchHome() {
      active = { ...remote, home: "https://other.test/" };
    },
  };
}

test("new commands open the YAML draft with the editable name selected and no prompts or requests", async () => {
  for (const [command, kind, title] of [
    ["newAutomation", "automation", "New automation"],
    ["newScript", "script", "New script"],
    ["newDashboard", "dashboard", "Home"],
  ] as const) {
    const { run, drafts, opened, effects, destinations } = fixture();
    await run(command);
    assert.deepEqual(destinations, [[]]);
    assert.deepEqual(effects, []);
    assert.equal(drafts.length, 1);
    const [draft] = drafts;
    assert.equal(draft.home, home);
    assert.equal(draft.kind, kind);
    assert.ok(draft.isNew);
    const config = parseDraft(draft.text, kind);
    if (kind === "dashboard")
      assert.deepEqual(config, { views: [{ title, cards: [] }] });
    else {
      assert.equal(config.alias, title);
      if (kind === "automation")
        assert.ok(!Object.hasOwn(config, "initial_state"));
    }
    assert.equal(opened.length, 1);
    const [{ doc, selection, preview }] = opened;
    assert.equal(preview, false);
    assert.equal(doc.getText(), draft.text);
    assert.equal(draft.text.slice(selection.start, selection.end), title);
  }
});

function original(kind: DocumentKind, text: string) {
  const draft = new Draft(
    home,
    { kind, id: kind + ".hall" },
    { key: "stored", snapshot: { text: "alias: Saved\n", revision: "abc" } },
  );
  const doc = { getText: () => text } as TextDocument;
  return { draft, doc };
}

test("duplicate opens the editor's current YAML locally without changing the saved draft", async () => {
  for (const kind of kinds) {
    const { duplicate, drafts, opened, effects } = fixture();
    const text =
      kind === "dashboard"
        ? "views: [] # current\n"
        : `alias: Hall # current\n${kind === "automation" ? "actions" : "sequence"}: []\n`;
    const { doc, draft } = original(kind, text);
    await duplicate(doc, draft);
    assert.deepEqual(effects, []);
    assert.equal(draft.text, "alias: Saved\n");
    assert.equal(drafts.length, 1);
    const [copy] = drafts;
    assert.ok(copy.isNew);
    assert.equal(copy.kind, kind);
    assert.equal(copy.home, home);
    assert.equal(opened.length, 1);
    const [{ selection, preview }] = opened;
    assert.equal(preview, false);
    if (kind === "dashboard") {
      assert.equal(copy.text, text);
      assert.equal(selection.start, 0);
      assert.equal(selection.end, 0);
    } else {
      assert.equal(
        copy.text.slice(selection.start, selection.end),
        "Hall copy",
      );
      assert.ok(copy.text.includes("# current"));
      assert.equal(
        parseDraft(copy.text, kind).initial_state,
        kind === "automation" ? false : undefined,
      );
    }
  }
});

test("reject stale Explorer folders and stale home selection", async () => {
  const connected = fixture();
  connected.switchHome();
  await connected.run("newScript", {
    kind: "script",
    remote: connected.remote,
  });

  const selecting = fixture(false);
  const pending = selecting.run("newAutomation");
  selecting.switchHome();
  await pending;
  for (const result of [connected, selecting]) {
    assert.deepEqual(result.effects, []);
    assert.deepEqual(result.drafts, []);
    assert.deepEqual(result.opened, []);
  }
});

function category(remote: Remote, scope: DocumentKind) {
  return {
    kind: "category",
    id: "hall",
    label: "Hallway",
    remote,
    scope,
    children: [],
  };
}

test("blank and blueprint drafts carry the selected category without writing to the home", async () => {
  for (const [command, kind] of [
    ["newAutomation", "automation"],
    ["newScript", "script"],
  ] as const) {
    const h = fixture(true, true);
    const folder = category(h.remote, kind);
    await h.run(command, folder);
    await h.run(command + "FromBlueprint", folder);
    assert.deepEqual(h.effects, ["blueprint/list", "picker"]);
    assert.deepEqual(h.destinations, [
      [{ id: "hall", name: "Hallway" }],
      [{ id: "hall", name: "Hallway" }],
    ]);
    assert.equal(h.opened.length, 2);
    assert.match(h.drafts[1].text, /use_blueprint:/);
  }
});

test("reject unsupported, mismatched and stale categories before opening a picker", async () => {
  const unsupported = fixture();
  await unsupported.run("newScript", category(unsupported.remote, "script"));
  const h = fixture(true, true);
  await h.run("newScriptFromBlueprint", category(h.remote, "automation"));
  await h.run("newDashboard", category(h.remote, "dashboard"));
  await h.run(
    "newAutomationFromBlueprint",
    category({ ...h.remote }, "automation"),
  );
  for (const result of [unsupported, h]) {
    assert.deepEqual(result.effects, []);
    assert.deepEqual(result.drafts, []);
  }
});

test("a category cannot follow a blueprint selection to another home", async () => {
  const h = fixture(true, true);
  window.showQuickPick = (items: unknown[]) => {
    h.switchHome();
    return items[0];
  };
  await h.run("newScriptFromBlueprint", category(h.remote, "script"));
  assert.deepEqual(h.effects, ["blueprint/list"]);
  assert.deepEqual(h.drafts, []);
});

test("offline and cross-home copies retain the original home without selecting or contacting a home", async () => {
  for (const connected of [false, true]) {
    const h = fixture(connected);
    if (connected) h.switchHome();
    const { doc, draft } = original(
      "automation",
      "alias: Hall\ninitial_state: true\nactions: []",
    );
    await h.duplicate(doc, draft);
    assert.equal(h.selections(), 0);
    assert.deepEqual(h.effects, []);
    assert.equal(h.opened.length, 1);
    const [copy] = h.drafts;
    assert.equal(copy.home, home);
    assert.ok(copy.isNew);
    assert.deepEqual(parseDraft(copy.text), {
      alias: "Hall copy",
      initial_state: false,
      actions: [],
    });
    assert.match(h.messages[0], /local copy for example.test/);
  }
});

test("a connection change while the local copy opens does not steal focus", async () => {
  const h = fixture(false);
  const { doc, draft } = original("script", "alias: Hall\nsequence: []");
  const pending = h.duplicate(doc, draft);
  h.switchHome();
  await pending;
  assert.equal(h.drafts[0].home, home);
  assert.deepEqual(h.opened, []);
  assert.match(h.messages[0], /Local Drafts for example.test/);
});

test("missing and closed sources never create a local copy", async () => {
  const h = fixture(false);
  const { doc, draft } = original("script", "alias: Hall\nsequence: []");
  await assert.rejects(
    h.duplicate(doc, undefined as unknown as Draft),
    /Open the draft/,
  );
  await assert.rejects(
    h.duplicate(Object.assign(doc, { isClosed: true }), draft),
    /Open the draft/,
  );
  await assert.rejects(
    h.duplicate(undefined as unknown as TextDocument, draft),
    /Open the draft/,
  );
  assert.deepEqual(h.drafts, []);
  assert.equal(h.selections(), 0);
});

test("capture refreshes after picking and only creates a local scene for available lights", async () => {
  const { remote, run, drafts, opened } = fixture();
  remote.client.result.capabilities.push(
    "scene.create",
    "scene.save",
    "scene.open",
  );
  const calls: string[] = [];
  remote.client.request = (async (command: string) => {
    calls.push(command);
    return [
      { entity_id: "light.hall", state: calls.length === 1 ? "off" : "on" },
      {
        entity_id: "switch.desk",
        state: calls.length === 1 ? "on" : "unavailable",
      },
    ];
  }) as Remote["client"]["request"];
  window.showQuickPick = (items: unknown[]) => items;
  const warnings: string[] = [];
  window.showWarningMessage = (message: string) => warnings.push(message);
  await run("captureScene", { kind: "scene", remote: { ...remote } });
  assert.equal(calls.length, 0);
  await run("captureScene", { kind: "scene", remote });
  assert.deepEqual(calls, ["get_states", "get_states"]);
  assert.deepEqual(warnings, ["Left out, unavailable now: switch.desk."]);
  assert.equal(opened.length, 1);
  assert.deepEqual(parseDraft(drafts[0].text, "scene").entities, {
    "light.hall": { state: "on" },
  });
});

test("capture says why when nothing it could use is left", async () => {
  const { remote, run, drafts } = fixture();
  const errors: string[] = [];
  window.showErrorMessage = (message: string) => errors.push(message);
  remote.client.request = (async () => [
    { entity_id: "light.hall", state: "unavailable" },
  ]) as Remote["client"]["request"];
  window.showQuickPick = (items: unknown[]) => items;
  await run("captureScene");
  assert.deepEqual(errors, ["Left out, unavailable now: light.hall."]);
  assert.equal(drafts.length, 0);
});

test("capture stops on a home switch before refreshing selected states", async () => {
  const { remote, run, drafts, switchHome } = fixture();
  let calls = 0;
  remote.client.request = (async () => {
    calls++;
    return [{ entity_id: "light.hall", state: "on" }];
  }) as Remote["client"]["request"];
  window.showQuickPick = (items: unknown[]) => {
    switchHome();
    return items;
  };
  await run("captureScene");
  assert.equal(calls, 1);
  assert.equal(drafts.length, 0);
});

test("selected device lights can be captured directly into a same-home scene editor", async () => {
  const draft = { home, kind: "scene" } as Draft;
  const device = {};
  const { remote, run, drafts } = fixture(true, false, {
    lookup: () => draft,
    members: (node) =>
      node === device ? ["light.hall", "sensor.hall"] : undefined,
  });
  const updates: string[] = [];
  window.activeTextEditor = {
    document: {
      uri: {},
      version: 1,
      getText: () => "name: Evening\nentities:\n  switch.porch: off\n",
      positionAt: (offset: number) => offset,
    },
    edit: (
      apply: (edit: {
        replace: (range: unknown, text: string) => void;
      }) => void,
    ) => {
      apply({ replace: (_, text) => updates.push(text) });
      return true;
    },
  };
  remote.client.request = (async () => [
    { entity_id: "light.hall", state: "on" },
    { entity_id: "light.study", state: "on" },
    { entity_id: "sensor.hall", state: "on" },
  ]) as Remote["client"]["request"];
  window.showQuickPick = (items: { picked: boolean }[]) =>
    items.filter((item) => item.picked);
  window.showInformationMessage = () => ({ id: "update" });
  const warnings: string[] = [];
  window.showWarningMessage = (message: string) => warnings.push(message);
  await run("captureScene", device);
  assert.deepEqual(warnings, ["Left out: 1 sensor. A scene cannot set it."]);
  assert.equal(drafts.length, 0);
  assert.equal(updates.length, 1);
  assert.deepEqual(parseDraft(updates[0], "scene").entities, {
    "light.hall": { state: "on" },
    "switch.porch": "off",
  });
});
