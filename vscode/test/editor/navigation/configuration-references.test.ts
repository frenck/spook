import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { WorkspaceFolder } from "vscode";

import {
  type ParsedFile,
  project,
} from "../../../src/editor/configuration/project.ts";
import type { configurationProjects } from "../../../src/editor/configuration/workspace.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";
import { scriptIdentities } from "../../../src/editor/scripts/identities.ts";

function workspace(files: Record<string, string>) {
  const cache = new Map<string, ParsedFile>();
  return {
    cache,
    load: () =>
      project(
        {
          async list() {
            return Object.keys(files).map((name) => ({
              name,
              directory: false,
            }));
          },
          async read(path) {
            assert.notEqual(path, "secrets.yaml");
            return files[path];
          },
        },
        cache,
      ),
  };
}

test("references follow the active include graph and use original UTF-16 columns", async () => {
  const files: Record<string, string> = {
    "configuration.yaml":
      "automation: !include automations.yaml\nscript: !include scripts.yaml\ngroup: !include groups.yaml",
    "automations.yaml":
      "- triggers:\n    - trigger: state\n      entity_id: [light.desk, light.desk_2]\n  actions: []",
    "scripts.yaml": [
      "test:",
      "  sequence:",
      "    - stop: >- # {{ states.light.desk }}",
      "        👻 {{ states.light.desk.state }} {{ is_state('light.desk', 'on') }}",
      '    - stop: "{{ states(\\"light.desk\\") }}"',
    ].join("\r\n"),
    "groups.yaml": "room:\n  entities: ['light.desk']",
    "outside.yaml": "entity_id: light.desk",
  };
  const host = workspace(files);
  const first = await host.load();
  const matches = first.entityLocations(
    "scripts.yaml",
    files["scripts.yaml"].indexOf("light.desk.state") + 2,
  );
  assert.equal(matches.length, 5);
  for (const { path, start, end } of matches) {
    const line = files[path].split(/\r?\n/)[start.line - 1];
    assert.equal(line.slice(start.col - 1, end.col - 1), "light.desk");
  }
  files["scripts.yaml"] = "other: {sequence: []}";
  host.cache.delete("scripts.yaml");
  const second = await host.load();
  assert.equal(second.entityReferences("light.desk").length, 2);
  assert.equal(second.entityReferences("light.desk_2").length, 1);
});

test("omit secrets, aliases, comments, literal service calls, and dynamic template fragments", async () => {
  const text = [
    "automation: !include secrets.yaml",
    "customize:",
    "  light.desk: {friendly_name: Desk}",
    "action: light.desk",
    "entity_id: !secret light.desk",
    "entities: &foo [light.desk]",
    "other: *foo",
    "title: light.desk # light.desk",
    "key: \"{# {{ states.light.desk }} #} {{ trigger.id }} {{ states('light.desk' ~ suffix) }}\"",
  ].join("\n");
  const home = await workspace({
    "configuration.yaml": text,
    "secrets.yaml": "light.desk: private",
  }).load();
  assert.equal(home.entityReferences("trigger.id").length, 0);
  assert.equal(home.entityReferences("light.desk").length, 1);
  assert.deepEqual(
    home.entityLocations("configuration.yaml", text.indexOf("!secret") + 9),
    [],
  );
});

test("a template ends at its own braces, not at some in a text or a dictionary", async () => {
  const count = async (stop: string) => {
    const home = await workspace({
      "configuration.yaml":
        "script:\n  test:\n    sequence:\n      - stop: " + stop,
    }).load();
    return home.entityReferences("light.desk").length;
  };
  assert.equal(await count(`"{{ ['}}', states('light.desk')] }}"`), 1);
  assert.equal(await count(`'{{ [''}}'', states(''light.desk'')] }}'`), 1);
  assert.equal(
    await count(String.raw`"{{ [\"}}\", states(\"light.desk\")] }}"`),
    1,
  );
  assert.equal(
    await count(`"{{ [{'a': {'b': 1}}, states('light.desk')] }}"`),
    1,
  );
  assert.equal(await count(`"{{ states('light.desk' ~ '}}') }}"`), 0);
  assert.equal(
    await count(`"{% raw %}{{ states('light.desk') }}{% endraw %}"`),
    0,
  );
});

test("script calls are handled once by the script reference provider", async () => {
  const text =
    "script:\n  child:\n    sequence: []\n  parent:\n    sequence:\n      - action: script.child";
  const home = await workspace({ "configuration.yaml": text }).load();
  const offset = text.indexOf("script.child");
  assert.equal(
    home.scriptLocations("configuration.yaml", offset, "references").length,
    1,
  );
  assert.deepEqual(home.entityLocations("configuration.yaml", offset), []);
});

test("block headers never supply references or redirect the selection into comments", async () => {
  const text = [
    "entities:",
    "  - >- # light.hall",
    "    light.hall",
    "  - |- # {{ states('light.hall') }}",
    "    light.kitchen",
  ].join("\r\n");
  const home = await workspace({ "configuration.yaml": text }).load();
  for (const [id, line] of [
    ["light.hall", 3],
    ["light.kitchen", 5],
  ] as const) {
    assert.deepEqual(home.entityReferences(id), [
      {
        path: "configuration.yaml",
        start: { line, col: 5 },
        end: { line, col: 5 + id.length },
      },
    ]);
  }
});

test("script definitions, calls, targets, templates and the inspector share the same references", async () => {
  const text = `automation:
  - actions:
      - action: script.welcome
      - action: script.turn_on
        target:
          entity_id: script.welcome
      - stop: "{{ states('script.welcome') }}"
script:
  welcome:
    sequence: []`;
  const path = "configuration.yaml";
  const home = await workspace({ [path]: text }).load();
  const matches = home.entityReferences("script.welcome");
  assert.deepEqual(
    matches.map((item) => item.start.line),
    [3, 6, 7],
  );
  assert.deepEqual(home.entityReferences("script.turn_on"), []);
  for (const { index } of text.matchAll(/welcome/g)) {
    assert.deepEqual(home.entityLocations(path, index), []);
    assert.deepEqual(home.scriptLocations(path, index, "references"), matches);
    assert.equal(home.scriptLocations(path, index, "all").length, 4);
  }
  assert.equal(
    home.scriptLocations(
      path,
      text.lastIndexOf("script.welcome"),
      "definition",
    )[0].start.line,
    9,
  );
});

const api =
  "data:text/javascript," +
  encodeURIComponent(`
    export const window={}, workspace={}, languages={}, QuickPickItemKind={Separator:-1};
    export class Range { constructor(...parts) { this.parts=parts; } }
    export class Location { constructor(uri,range) { Object.assign(this,{uri,range}); } }
    export class FileSystemError {}
    export const FileType={}, Uri={joinPath:(folder,path)=>folder.toString()+"/"+path};
  `);
const { window, workspace: editor } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { showConfigurationReferences, linkedReferences } =
  await import("../../../src/editor/navigation/configuration-references.ts").finally(
    () => hooks.deregister(),
  );

test("inspector scopes the picker to the linked home and drops stale selections", async () => {
  const data = await workspace({
    "configuration.yaml": "entity_id: light.desk # private",
  }).load();
  const linked = {
    name: "House",
    uri: { toString: () => "file:/house" },
  } as WorkspaceFolder;
  editor.workspaceFolders = [linked, { name: "Other" }];
  editor.isTrusted = true;
  const projects = {
    async forFolder(folder: WorkspaceFolder) {
      assert.equal(folder, linked);
      return { data, current: () => true };
    },
  } as unknown as ReturnType<typeof configurationProjects>;
  let active = true;
  let opens = 0;
  let selections = 0;
  let cancel = false;
  window.showQuickPick = async (items: unknown[]) => {
    assert.equal(items.length, 2);
    assert.doesNotMatch(JSON.stringify(items), /private/);
    if (cancel) active = false;
    return items[1];
  };
  editor.openTextDocument = async (path: string) => {
    assert.equal(path, "file:/house/configuration.yaml");
    opens++;
    return { getText: () => "light.desk" };
  };
  window.showTextDocument = async (
    _: unknown,
    options: { selection: { parts: number[] } },
  ) => {
    assert.deepEqual(options.selection.parts, [0, 11, 0, 21]);
    selections++;
  };
  const show = () =>
    showConfigurationReferences(
      projects,
      (folder) => folder === linked,
      "light.desk",
      () => active,
    );
  await show();
  cancel = true;
  await show();
  assert.equal(opens, 1);
  assert.equal(selections, 1);
});

test("linked document inventory spans sections and counts script targets once", async () => {
  const text = `automation:
  - actions:
      - action: script.welcome
  - actions:
      - action: script.turn_on
        target:
          entity_id: script.welcome
script:
  welcome:
    sequence:
      - stop: "{{ states('sensor.temp') }}"
`;
  const home = await workspace({ "configuration.yaml": text }).load();
  const uses = home
    .documentEntities("configuration.yaml")
    .sort((a, b) => a.start - b.start);
  assert.deepEqual(
    uses.map(({ id }) => id),
    ["script.welcome", "script.welcome", "sensor.temp"],
  );
  for (const { start, id } of uses)
    assert.equal(text.slice(start, start + id.length), id);
});

test("legacy entity_id lists preserve original columns, including repeated IDs", async () => {
  const text =
    "entity_id: 'light.one, light.two,light.one'\nsource: 'light.one,light.two'\n";
  const home = await workspace({ "configuration.yaml": text }).load();
  assert.deepEqual(
    home
      .documentEntities("configuration.yaml")
      .map(({ start, id }) => [start, id]),
    [
      [12, "light.one"],
      [23, "light.two"],
      [33, "light.one"],
    ],
  );
});

test("linked references return sorted locations without opening documents or showing UI", async () => {
  const folder = {
    name: "Home",
    uri: { toString: () => "file:/home" },
  } as WorkspaceFolder;
  const other = {
    name: "Other",
    uri: { toString: () => "file:/other" },
  } as WorkspaceFolder;
  const data = await workspace({
    "configuration.yaml":
      "script: !include scripts.yaml\nentity_id: light.desk # private",
    "scripts.yaml":
      "test:\n  sequence:\n    - stop: \"👻 {{ states('light.desk') }}\"",
  }).load();
  let active = true;
  let fresh = true;
  let linked = true;
  const projects = {
    async forFolder(selected: WorkspaceFolder) {
      assert.equal(selected, folder);
      return { data, current: () => fresh };
    },
  } as unknown as ReturnType<typeof configurationProjects>;
  window.showQuickPick =
    window.showInformationMessage =
    editor.openTextDocument =
      () => assert.fail("collector must not open UI");
  editor.workspaceFolders = [other, folder];
  editor.isTrusted = true;
  const collect = () =>
    linkedReferences(
      projects,
      (f) => linked && f === folder,
      "light.desk",
      () => active,
    );
  const result = await collect();
  assert.equal(result.truncated, false);
  assert.equal(result.current(), true);
  assert.deepEqual(
    result.hits.map(({ folder, path, location }) => [
      folder,
      path,
      location.uri.toString(),
    ]),
    [
      ["Home", "configuration.yaml", "file:/home/configuration.yaml"],
      ["Home", "scripts.yaml", "file:/home/scripts.yaml"],
    ],
  );
  assert.deepEqual(
    (result.hits[0].location.range as unknown as { parts: number[] }).parts,
    [1, 11, 1, 21],
  );
  assert.doesNotMatch(JSON.stringify(result.hits), /private/);
  fresh = false;
  assert.equal(result.current(), false);
  fresh = true;
  linked = false;
  assert.equal(result.current(), false);
  linked = true;
  editor.workspaceFolders = [other];
  assert.equal(result.current(), false);
  editor.workspaceFolders = [folder];
  active = false;
  assert.equal(result.current(), false);
  active = true;
  editor.isTrusted = false;
  assert.equal(result.current(), false);
  assert.deepEqual((await collect()).hits, []);
});

test("incomplete projects leave other results available and stale loads are dropped", async () => {
  const one = { name: "One", uri: { toString: () => "file:/one" } };
  const two = { name: "Two", uri: { toString: () => "file:/two" } };
  editor.isTrusted = true;
  editor.workspaceFolders = [one, two];
  const data = await workspace({
    "configuration.yaml": "entity_id: light.desk",
  }).load();
  let active = true;
  const projects = {
    async forFolder(folder: WorkspaceFolder) {
      if (folder.name === "Two") throw new Error("unavailable");
      return { data, current: () => true };
    },
  } as unknown as ReturnType<typeof configurationProjects>;
  const collect = () =>
    linkedReferences(
      projects,
      () => true,
      "light.desk",
      () => active,
    );
  const result = await collect();
  assert.equal(result.hits.length, 1);
  assert.equal(result.truncated, true);
  assert.equal(result.current(), true);
  const pending = collect();
  active = false;
  const stale = await pending;
  assert.equal(stale.current(), false);
  assert.deepEqual(stale.hits, []);
});

test("cap collected locations across linked folders", async () => {
  editor.isTrusted = true;
  editor.workspaceFolders = ["A", "B"].map((name) => ({
    name,
    uri: { toString: () => "file:/" + name },
  }));
  const data = await workspace({
    "configuration.yaml":
      "entities: [" + Array(501).fill("light.desk").join(", ") + "]",
  }).load();
  const projects = {
    async forFolder() {
      return { data, current: () => true };
    },
  } as unknown as ReturnType<typeof configurationProjects>;
  const result = await linkedReferences(
    projects,
    () => true,
    "light.desk",
    () => true,
  );
  assert.equal(result.hits.length, 1000);
  assert.equal(result.hits.at(-1)?.folder, "B");
  assert.equal(result.truncated, true);
  assert.equal(result.limited, true);
});

test("picker roles reuse indexed offsets without rereading linked files", async () => {
  const files = {
    "configuration.yaml": `automation: !include automations.yaml
script: !include scripts.yaml
lovelace:
  dashboards:
    my-wall: {mode: yaml, filename: wall.yaml, title: Wall}`,
    "automations.yaml": `- alias: 🌙
  triggers:
    - trigger: state
      entity_id: light.desk
  conditions:
    - condition: state
      entity_id: light.desk
      state: "on"
  actions: []`.replaceAll("\n", "\r\n"),
    "scripts.yaml":
      "desk:\n  sequence:\n    - action: light.turn_on\n      target: {entity_id: light.desk}",
    "wall.yaml": "views: [{cards: [{type: tile, entity: light.desk}]}]",
  };
  const data = await workspace(files).load();
  const reads: string[] = [];
  const read = data.readSource;
  let active = true;
  data.readSource = async (path) => {
    reads.push(path);
    return read(path);
  };
  editor.isTrusted = true;
  editor.workspaceFolders = [
    { name: "Home", uri: { toString: () => "file:/home" } },
  ];
  const projects = {
    async forFolder() {
      return { data, current: () => active };
    },
  } as unknown as ReturnType<typeof configurationProjects>;
  const collect = (labels = false) =>
    linkedReferences(
      projects,
      () => true,
      "light.desk",
      () => true,
      labels,
    );
  const native = await collect();
  assert.equal(native.hits.length, 4);
  assert.deepEqual(reads, []);
  const result = await collect(true);
  assert.deepEqual(
    result.hits.map((hit) => hit.role),
    ["Trigger", "Condition", "Action", "Display"],
  );
  assert.deepEqual(reads, []);
  const role = data.referenceRole;
  data.referenceRole = (...args) => {
    active = false;
    return role(...args);
  };
  const stale = await collect(true);
  assert.deepEqual(stale.hits, []);
  assert.equal(stale.current(), false);
});

async function renamedScript() {
  const data = await workspace({
    "configuration.yaml": `automation:
  - actions:
      - action: script.porch
      - action: script.turn_on
        target:
          entity_id: script.lamp
      - action: script.lamp
      - stop: "{{ states('script.porch') }}"`,
  }).load();
  const projects = {
    async forFolder() {
      return { data, current: () => true };
    },
  } as unknown as ReturnType<typeof configurationProjects>;
  editor.isTrusted = true;
  editor.workspaceFolders = [
    { name: "Home", uri: { toString: () => "file:/home" } },
  ];
  let snapshot = scriptIdentities([
    { entity_id: "script.lamp", ownership: "file", script_key: "porch" },
    { entity_id: "script.porch", ownership: "file", script_key: "lamp" },
  ]);
  let home = {
    supportsScriptIdentities: true,
    scripts: async () => snapshot,
  } as HomeData;
  const live = async () => home;
  const args = [projects, () => true, "script.lamp", () => true] as const;
  return {
    collect: (roles = true) => linkedReferences(...args, roles, live),
    show: () => showConfigurationReferences(...args, live),
    invalidate() {
      snapshot = scriptIdentities([]);
    },
    switchHome() {
      home = { ...home };
    },
    data,
  };
}

test("renamed script references only match direct action and current entity spellings", async () => {
  const f = await renamedScript();
  const result = await f.collect();
  assert.deepEqual(
    result.hits.map((hit) => [
      hit.role,
      (hit.location.range as unknown as { parts: number[] }).parts,
    ]),
    [
      ["Action", [2, 16, 2, 28]],
      ["Action", [5, 21, 5, 32]],
    ],
  );
  const [action, entity] = result.hits;
  assert.equal(await action.valid?.("script.porch"), true);
  assert.equal(await action.valid?.("script.lamp"), false);
  assert.equal(await entity.valid?.("script.lamp"), true);
  assert.equal(await entity.valid?.("script.porch"), false);
  f.invalidate();
  assert.equal(await action.valid?.("script.porch"), false);
});

test("discard linked matches if script ownership or home changes while reading roles", async () => {
  for (const change of ["invalidate", "switchHome"] as const) {
    const f = await renamedScript();
    const role = f.data.referenceRole;
    f.data.referenceRole = (...args) => {
      f[change]();
      return role(...args);
    };
    const result = await f.collect();
    assert.deepEqual(result.hits, []);
    assert.equal(result.current(), false);
  }
});

test("the linked picker rechecks both the selected action text and the ownership snapshot", async () => {
  const f = await renamedScript();
  let selected = 0;
  let actual = "script.porch";
  window.showQuickPick = async (items: unknown[]) => items[1];
  editor.openTextDocument = async () => ({ getText: () => actual });
  window.showTextDocument = async () => {
    selected++;
  };
  await f.show();
  assert.equal(selected, 1);
  actual = "script.lamp";
  await f.show();
  assert.equal(selected, 1);
  actual = "script.porch";
  window.showQuickPick = async (items: unknown[]) => {
    f.invalidate();
    return items[1];
  };
  editor.openTextDocument = () => assert.fail("stale ownership");
  await f.show();
  assert.equal(selected, 1);
});
