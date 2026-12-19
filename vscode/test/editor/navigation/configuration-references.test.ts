import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import type { WorkspaceFolder } from "vscode";
import type { configurationProjects } from "../../../src/editor/configuration/workspace.ts";
import test from "node:test";
import {
  project,
  type ParsedFile,
} from "../../../src/editor/configuration/project.ts";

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

test("inspector scopes the picker to the linked home and drops stale selections", async () => {
  const api =
    "data:text/javascript," +
    encodeURIComponent(`
    export const window={}, workspace={}, languages={}, QuickPickItemKind={Separator:-1};
    export class Range { constructor(...parts) { this.parts=parts; } }
    export class Location {}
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
  const { showConfigurationReferences } =
    await import("../../../src/editor/navigation/configuration-references.ts").finally(
      () => hooks.deregister(),
    );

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
