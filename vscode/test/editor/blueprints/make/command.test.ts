import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext, Uri, WorkspaceFolder } from "vscode";

import type { Away } from "../../../../src/connection/away.ts";
import type { Remote } from "../../../../src/connection/session.ts";
import type { CompletionSource } from "../../../../src/editor/completion/source.ts";
import { sections } from "../../../../src/editor/configuration/sections.ts";
import type { Draft } from "../../../../src/editor/drafts/draft.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  // Making a blueprint of something.
  export const commands = {}, window = {}, workspace = {}, env = {};
  export const ViewColumn = {Beside: -2};
  export const QuickPickItemKind = {Separator: -1};
  export class ThemeIcon {constructor(id) {this.id = id}}
  export class Range {constructor(start, end) {this.start = start; this.end = end}}
  export class EventEmitter {fire() {} dispose() {}}
  export const FileType = {File: 1, Directory: 2};
  export class FileSystemError extends Error {code = "FileNotFound"}
  export const Uri = {
    from: (parts) => parts,
    joinPath: (uri, ...parts) => uriOf([uri.path, ...parts].join("/")),
  };
  export const uriOf = (path, scheme = "file") =>
    ({scheme, path, toString: () => scheme + "://" + path});
`);
const { commands, window, workspace, uriOf, FileSystemError } = await import(
  api
);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: api, shortCircuit: true } : next(name, context),
});
const { registerMakeBlueprint } =
  await import("../../../../src/editor/blueprints/make/command.ts");
const { studioHome } = await import("../../../../src/connection/home.ts");
hooks.deregister();

const home = "https://home.example.test/";
const hall = `alias: Hall light
triggers:
  - trigger: state
    entity_id: binary_sensor.hall
actions:
  - delay: "00:05:00"
  - action: light.turn_on
    target: {entity_id: light.hall}
    data: {message: "{{ states('light.hall') }}"}
`;

type Row = {
  label: string;
  description?: string;
  detail?: string;
  kind?: number;
};
type Fields = Record<string, unknown>;
type Handle = (type: string, fields: Fields) => unknown;

function setup(before = hall, inFile = false) {
  let text = before;
  const state = {
    remote: undefined as Remote | undefined,
    away: undefined as Away | undefined,
    visit: 0,
    // What somebody does with each list, name and question that comes by.
    lists: [] as ((rows: Row[], picked: Row[]) => Row[] | undefined)[],
    names: [] as (string | undefined)[],
    choices: [] as (string | undefined)[],
    // Anything can happen while something is asked.
    meanwhile: () => {},
    known: ["my_blueprints/hall_light.yaml"],
    files: new Map<string, string>(),
    // The folders in VS Code that are linked to the home, and what is in them.
    folders: [] as { name: string; uri: Uri }[],
    local: new Map<string, string>(),
    noRoom: false,
    studio: undefined as { name: string; uri: Uri } | undefined,
    // Something else than the answer of a home that agrees.
    answer: undefined as Handle | undefined,
  };
  const told: string[] = [];
  const shown: { title?: string; placeholder?: string; items: Row[] }[] = [];
  const asked: { title: string; prompt: string; value: string }[] = [];
  const requests: { type: string; fields: Fields }[] = [];
  const opened: unknown[] = [];

  const doc = {
    uri: inFile ? uriOf("/mine/automations.yaml") : uriOf("/hall", "spook"),
    version: 1,
    isClosed: false,
    getText: () => text,
    positionAt: (offset: number) => offset,
    offsetAt: (offset: number) => offset,
  };
  const draft = {
    kind: "automation",
    home,
    revision: "r1",
    busy: false,
  } as unknown as Draft;
  const editor = {
    document: doc,
    viewColumn: 1,
    selection: { active: before.indexOf("actions") },
    async edit(
      change: (edit: {
        replace(range: { start: number; end: number }, value: string): void;
      }) => void,
    ) {
      change({
        replace({ start, end }, value) {
          text = text.slice(0, start) + value + text.slice(end);
          doc.version++;
        },
      });
      return true;
    },
  };

  function answerOf(type: string, fields: Fields) {
    const other = state.answer?.(type, fields);
    if (other !== undefined) return other;
    if (type === "spook/editor/fill_in_blueprint") return filled(fields);
    const path = String(fields.path);
    if (type === "spook/editor/folder_change")
      return state.files.has(path)
        ? { refused: "exists" }
        : (state.files.set(path, "a folder"), {});
    assert.equal(type, "spook/editor/folder_write");
    if (state.files.has(path)) return { refused: "exists" };
    const data = Buffer.from(String(fields.data), "base64").toString();
    state.files.set(path, data);
    return { marker: "1", changed: 1, size: data.length, hash: "1" };
  }
  state.remote = {
    home,
    address: home,
    name: "Home",
    client: {
      result: {
        capabilities: ["editor.fill_in_blueprint", "editor.folder"],
      },
      async request(type: string, fields: Fields) {
        requests.push({ type, fields });
        return answerOf(type, fields);
      },
    },
  } as unknown as Remote;

  let html = "";
  let receive: (action: string) => Promise<void> = async () => {};
  let close: (() => void) | undefined;
  Object.assign(window, {
    activeTextEditor: editor,
    createQuickPick() {
      let accept = () => {};
      let hide = () => {};
      const picker = {
        items: [] as Row[],
        selectedItems: [] as Row[],
        activeItems: [] as Row[],
        title: "",
        placeholder: "",
        onDidAccept: (run: () => void) => void (accept = run),
        onDidHide: (run: () => void) => void (hide = run),
        show() {
          shown.push(picker);
          state.meanwhile();
          const act = state.lists.shift();
          const picked = act
            ? act(picker.items, picker.selectedItems)
            : // Enter, on what is there.
              picker.selectedItems.length
              ? picker.selectedItems
              : picker.activeItems;
          if (!picked) return hide();
          picker.selectedItems = picked;
          accept();
        },
        dispose() {},
      };
      return picker;
    },
    async showInputBox(options: {
      title: string;
      prompt: string;
      value: string;
      validateInput(value: string): string | undefined;
    }) {
      asked.push(options);
      state.meanwhile();
      if (!state.names.length) return options.value;
      const name = state.names.shift();
      if (name !== undefined)
        assert.equal(options.validateInput(name), undefined);
      return name;
    },
    async showWarningMessage(message: string) {
      told.push(message);
      return state.choices.shift();
    },
    showErrorMessage: async (message: string) => void told.push(message),
    createWebviewPanel() {
      const panel = {
        webview: {
          set html(next: string) {
            html = next;
          },
          onDidReceiveMessage(run: typeof receive) {
            receive = run;
          },
        },
        onDidDispose: (run: () => void) => void (close = run),
        dispose() {
          html = "";
          close?.();
        },
      };
      return panel;
    },
    async showTextDocument(shown: unknown) {
      opened.push(shown);
      return editor;
    },
  });
  Object.assign(workspace, {
    isTrusted: true,
    openTextDocument: async (options: unknown) => options,
    getWorkspaceFolder: (uri: Uri) =>
      state.folders.find((folder) => uri.path.startsWith(folder.uri.path)),
    fs: {
      async stat(uri: Uri) {
        if (!state.local.has(uri.path)) throw new FileSystemError();
      },
      async writeFile(uri: Uri, bytes: Uint8Array) {
        if (state.noRoom) throw new Error("The disk is full.");
        state.local.set(uri.path, new TextDecoder().decode(bytes));
      },
    },
  });
  Object.defineProperty(workspace, "workspaceFolders", {
    configurable: true,
    get: () => state.folders,
  });
  const registered = new Map<string, () => Promise<void>>();
  Object.assign(commands, {
    registerCommand: (id: string, run: () => Promise<void>) =>
      void registered.set(id, run),
  });

  const data = {
    inventory: async () => undefined,
    blueprints: async (_: string, age: number) => {
      assert.equal(age, 0);
      return state.known.map((path) => ({ path }));
    },
  } as unknown as HomeData;
  const { refresh } = registerMakeBlueprint(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      current: () => state.remote,
      away: () => state.away,
      lookup: () => (inFile ? undefined : draft),
      async resolve(_, offset) {
        const known = state.remote ? data : undefined;
        const at = inFile
          ? sections(text, "automation").find(
              ({ start, end }) => start <= offset && offset <= end,
            )
          : { kind: "automation", text, start: 0 };
        return { ...at, data: known } as CompletionSource;
      },
      sameVisit() {
        const from = state.visit;
        return () => state.visit === from;
      },
      fileOf: (path) => ({ path }) as Uri,
      linked: ({ name }) => name !== "Another home",
      studioFolder: () => state.studio as WorkspaceFolder | undefined,
    },
  );
  return {
    state,
    told,
    shown,
    asked,
    requests,
    opened,
    draft,
    doc,
    refresh,
    text: () => text,
    page: () => html,
    act: (action: string) => receive(action),
    run: () => registered.get("spook.makeBlueprint")!(),
  };
}

// What Home Assistant answers when the blueprint is right.
function filled({ blueprint, config }: Fields) {
  assert.match(String(blueprint), /^blueprint:/);
  const { input } = (config as { use_blueprint: { input: Fields } })
    .use_blueprint;
  return {
    config: {
      alias: "Hall light",
      ...("light" in input && { variables: { light: input.light } }),
      triggers: [{ trigger: "state", entity_id: "binary_sensor.hall" }],
      actions: [
        { delay: "00:05:00" },
        {
          action: "light.turn_on",
          target: { entity_id: "light.hall" },
          data: {
            message:
              "light" in input
                ? "{{ states(light) }}"
                : "{{ states('light.hall') }}",
          },
        },
      ],
    },
    not_kept: [],
  };
}

const saved = "blueprints/automation/my_blueprints/hall_light.yaml";

test("asks what and how it is called, shows the blueprint, saves it, and uses it", async () => {
  const host = setup();
  await host.run();

  const [first, second] = host.shown;
  assert.match(first.title!, /1 of 2/);
  assert.deepEqual(
    first.items.map(({ label, description, detail }) => [
      label,
      description,
      detail,
    ]),
    [
      ["Different in every home", undefined, undefined],
      ["binary_sensor.hall", "Entity", "Used in 1 trigger."],
      ["light.hall", "Entity", "Used in 1 action and in 1 template."],
      ["What people like to change", undefined, undefined],
      ["Duration (Delay)", "00:05:00", "Used in 1 action."],
    ],
  );
  assert.deepEqual(
    second.items.map(({ label, description }) => [label, description]),
    [
      ["Show the Blueprint", undefined],
      ["Binary sensor", "binary_sensor.hall"],
      ["Light", "light.hall"],
    ],
  );
  assert.match(host.page(), /Hall light/);
  assert.match(host.page(), /Home Assistant filled this in/);
  assert.match(host.page(), /entity_id: !input light/);
  assert.deepEqual([...host.state.files], []);

  await host.act("save");
  assert.equal(host.asked[0].value, "my_blueprints/hall_light.yaml");
  assert.match(host.state.files.get(saved)!, /delay: "00:05:00"/);
  assert.match(host.page(), /Your blueprint is saved/);
  assert.doesNotMatch(host.page(), /does not list it yet/);
  assert.equal(host.text(), hall);

  await host.act("open");
  assert.deepEqual(host.opened, [{ path: saved }]);
  await host.act("use");
  assert.equal(
    host.text(),
    `alias: Hall light
use_blueprint:
  path: my_blueprints/hall_light.yaml
  input:
    binary_sensor: binary_sensor.hall
    light: light.hall
`,
  );
  assert.equal(host.page(), "");
  assert.deepEqual(host.told, []);
});

test("gives an input the name somebody types, and never one name twice", async () => {
  const host = setup();
  host.state.remote = undefined;
  host.state.lists = [
    (_, ticked) => ticked,
    (rows) => rows.slice(1, 2),
    (rows) => rows.slice(2, 3),
    (rows) => rows.slice(2, 3),
    (rows) => rows.slice(0, 1),
  ];
  // The last one is Escape: that name stays.
  host.state.names = ["Motion", "Motion", undefined];
  await host.run();
  assert.match(host.page(), /motion:\n/);
  assert.match(host.page(), /name: Motion 2\n/);
  assert.match(host.page(), /entity_id: !input motion_2/);
});

test("does nothing when somebody closes a question", async () => {
  const list = setup();
  list.state.lists = [() => undefined];
  await list.run();

  const names = setup();
  names.state.lists = [(_, ticked) => ticked, () => undefined];
  await names.run();
  for (const host of [list, names]) {
    assert.equal(host.page(), "");
    assert.deepEqual(host.requests, []);
    assert.deepEqual(host.told, []);
  }

  const path = setup();
  await path.run();
  path.state.names = [undefined];
  await path.act("save");
  assert.deepEqual([...path.state.files], []);
  await path.act("cancel");
  assert.equal(path.page(), "");
});

test("never writes over a file that is there", async () => {
  const host = setup();
  host.state.files.set("blueprints", "a folder");
  host.state.files.set(saved, "somebody's");
  host.state.names = ["my_blueprints/hall_light.yaml", "my_blueprints/other"];
  await host.run();
  await host.act("save");
  assert.match(host.asked[1].prompt, /with this name already/);
  assert.equal(host.state.files.get(saved), "somebody's");
  assert.match(
    host.state.files.get("blueprints/automation/my_blueprints/other.yaml")!,
    /^blueprint:/,
  );
  // This home does not list it, so somebody has to know.
  assert.match(host.page(), /does not list it yet/);
});

test("does not save what Home Assistant fills in differently", async () => {
  const other = setup();
  other.state.answer = () => ({
    config: { alias: "Hall light", triggers: [], actions: [] },
    not_kept: [],
  });
  await other.run();
  assert.match(other.told[0], /does not do the same as what you have/);

  const refused = setup();
  refused.state.answer = () => ({ problem: "No such selector" });
  await refused.run();
  assert.match(refused.told[0], /cannot use this blueprint.*No such selector/);
  for (const host of [other, refused]) assert.equal(host.page(), "");
});

test("writes nothing once the draft, the home or the visit is another one", async () => {
  const typed = setup();
  typed.state.meanwhile = () => typed.doc.version++;
  await typed.run();
  assert.match(typed.told[0], /changed since you started/);
  assert.equal(typed.page(), "");

  const later = setup();
  await later.run();
  later.state.meanwhile = () => later.doc.version++;
  await later.act("save");
  assert.match(later.told[0], /changed since you started/);

  const gone = setup();
  await gone.run();
  gone.state.meanwhile = () => (gone.state.remote = undefined);
  await gone.act("save");
  assert.match(gone.told[0], /connection changed/);
  for (const host of [typed, later, gone])
    assert.deepEqual([...host.state.files], []);

  // After saving, the draft is still not written over.
  const used = setup();
  await used.run();
  await used.act("save");
  used.doc.version++;
  await used.act("use");
  assert.match(used.told[0], /changed since you started/);
  assert.equal(used.text(), hall);

  const left = setup();
  await left.run();
  left.refresh();
  assert.notEqual(left.page(), "");
  left.state.visit++;
  left.refresh();
  assert.equal(left.page(), "");
});

test("without a home there is a document, and a reason", async () => {
  const away = setup();
  away.state.remote = undefined;
  await away.run();
  assert.match(away.shown[0].placeholder!, /only IDs and no names/);
  assert.match(away.page(), /not connected to your home/);
  assert.match(away.page(), /Home Assistant did not look at it/);
  assert.match(away.page(), /blueprints\/automation in the configuration/);
  assert.doesNotMatch(away.page(), /data-action="save"/);
  await away.act("document");
  const [document] = away.opened as { language: string; content: string }[];
  assert.equal(document.language, "yaml");
  assert.match(document.content, /^blueprint:/);
  // A page cannot ask for what it does not offer.
  await away.act("save");
  assert.match(away.told[0], /not connected/);

  const noFolder = setup();
  noFolder.state.remote!.client.result.capabilities = [];
  await noFolder.run();
  assert.match(noFolder.page(), /needs an administrator/);
  assert.deepEqual(noFolder.requests, []);
});

test("asks once more before a password goes along", async () => {
  const text = hall.replace(
    "alias: Hall light\n",
    "alias: Hall light\n# api_key: 0123456789abcdef0123456789abcdef\n",
  );
  const host = setup(text);
  await host.run();
  assert.match(host.page(), /Look at this first/);
  assert.match(host.page(), /looks like a password or a token/);
  host.state.choices = [undefined, "Save Anyway"];
  await host.act("save");
  assert.deepEqual([...host.state.files], []);
  await host.act("save");
  assert.ok(host.state.files.has(saved));
});

test("makes one of an automation in a file, and changes only that one", async () => {
  const file = `# Mine
- id: "1"
${hall.replace(/^(?=.)/gm, "  ")}
- alias: Other
  actions: []
`;
  const host = setup(file, true);
  await host.run();
  assert.match(host.page(), /entity_id: !input light/);
  await host.act("save");
  assert.doesNotMatch(host.page(), /your folder/);
  await host.act("use");
  assert.equal(
    host.text(),
    `# Mine
- id: "1"
  alias: Hall light
  use_blueprint:
    path: my_blueprints/hall_light.yaml
    input:
      binary_sensor: binary_sensor.hall
      light: light.hall

- alias: Other
  actions: []
`,
  );
});

const mine = { name: "Mine", uri: uriOf("/mine") };
const local = "/mine/" + saved;

test("puts the blueprint in the linked folder too", async () => {
  for (const inFile of [true, false]) {
    const text = inFile ? "- " + hall.replace(/\n(?=.)/g, "\n  ") : hall;
    const host = setup(text, inFile);
    const other = { name: "Another home", uri: uriOf("/other") };
    host.state.folders = [other, mine];
    await host.run();
    await host.act("save");
    assert.deepEqual([...host.state.local.keys()], [local]);
    assert.equal(host.state.local.get(local), host.state.files.get(saved));
    assert.match(host.page(), /It is in your folder Mine in VS Code too/);

    await host.act("open");
    assert.equal(String(host.opened.at(-1)), "file://" + local);
  }
});

test("leaves folders alone when nobody knows which one is meant", async () => {
  const host = setup();
  host.state.folders = [mine, { name: "Copy", uri: uriOf("/copy") }];
  await host.run();
  await host.act("save");
  assert.ok(host.state.files.has(saved));
  assert.deepEqual([...host.state.local], []);
});

test("never writes over a file in the linked folder, and saves nothing then", async () => {
  const host = setup();
  host.state.folders = [mine];
  host.state.local.set(local, "somebody's");
  host.state.names = ["my_blueprints/hall_light.yaml", undefined];
  await host.run();
  await host.act("save");
  assert.match(host.asked[1].prompt, /with this name already/);
  assert.equal(host.state.local.get(local), "somebody's");
  assert.deepEqual([...host.state.files], []);
});

test("does not write twice when the folder is the one of the home itself", async () => {
  const host = setup();
  host.state.folders = [mine];
  // What the home gets is in the folder right away.
  const set = host.state.files.set.bind(host.state.files);
  host.state.files.set = (path, data) => {
    host.state.local.set("/mine/" + path, "from the home");
    return set(path, data);
  };
  await host.run();
  await host.act("save");
  assert.equal(host.state.local.get(local), "from the home");
});

test("is saved at home, also when the folder does not take it", async () => {
  const host = setup();
  host.state.folders = [mine];
  host.state.noRoom = true;
  await host.run();
  await host.act("save");
  assert.ok(host.state.files.has(saved));
  assert.match(
    host.page(),
    /could not put it in your folder Mine: The disk is/,
  );
  assert.match(host.page(), /Let This Automation Use It/);
});

test("in Studio Code Server the open folder is the home", async () => {
  const host = setup();
  Object.assign(host.state.remote!, { home: studioHome });
  Object.assign(host.draft, { home: studioHome });
  await host.run();
  assert.doesNotMatch(host.page(), /Save…/);
  assert.match(host.page(), /Open the folder \/config in Studio Code Server/);

  const config = { name: "config", uri: uriOf("/config") };
  host.state.studio = config;
  host.state.folders = [config];
  host.state.local.set("/config/" + saved, "somebody's");
  host.state.names = ["my_blueprints/hall_light.yaml", "my_blueprints/other"];
  await host.run();
  await host.act("save");
  assert.match(host.asked[1].prompt, /with this name already/);
  assert.equal(host.state.local.get("/config/" + saved), "somebody's");

  const other = "/config/blueprints/automation/my_blueprints/other.yaml";
  assert.match(host.state.local.get(other)!, /^blueprint:/);
  assert.match(host.page(), /Your blueprint is saved/);
  assert.doesNotMatch(host.page(), /in VS Code too/);
  assert.ok(host.requests.every(({ type }) => !type.includes("folder")));
  await host.act("open");
  assert.equal(String(host.opened.at(-1)), "file://" + other);
});

test("says why there is no blueprint to make of something", async () => {
  const blueprint = setup("use_blueprint: {path: a/b.yaml}\n");
  await blueprint.run();
  assert.match(blueprint.told[0], /made from a blueprint already/);

  const nothing = setup("triggers: []\nactions:\n  - stop: Done\n");
  await nothing.run();
  assert.match(nothing.told[0], /nothing in here that can become an input/);

  const none = setup();
  Object.assign(window, { activeTextEditor: undefined });
  await none.run();
  assert.match(none.told[0], /Put the cursor in an automation/);
});
