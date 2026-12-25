import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import { project } from "../../../../src/editor/configuration/project.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import type { ResolveInput } from "../../../../src/editor/navigation/entities/navigation.ts";
import { folder } from "../../configuration/configuration-host.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const workspace={};
export const languages={registerDefinitionProvider(_,provider){return provider;}};
export const Uri={joinPath:(uri,...parts)=>[uri.path,...parts].join("/")};
export const FileType={};
export class FileSystemError extends Error{}
export class Location{constructor(uri,range){Object.assign(this,{uri,range});}}
export class Range{constructor(line,column,endLine,endColumn){Object.assign(this,{line,column,endLine,endColumn});}}
`);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { workspace } = await import(api);
const { entityNavigation } =
  await import("../../../../src/editor/navigation/entities/navigation.ts");
hooks.deregister();

async function host(
  id = "binary_sensor.renamed",
  platform = "template",
  key = "hall-door",
  editable?: boolean,
  fallback = false,
  resolveInput?: ResolveInput,
) {
  const files: Record<string, string> = {
    "configuration.yaml":
      "homeassistant:\n  packages: !include_dir_named packages",
    "packages/door.yaml":
      "template:\n  - unique_id: hall\n    binary_sensor:\n      - name: Front door\n        unique_id: door\n        state: '{{ true }}'",
  };
  files["packages/door.yaml"] +=
    "\ninput_boolean:\n  lighting: {}\nscene:\n  - id: night\n    name: Night\n    entities: {}";
  files["packages/door.yaml"] += `
automation:
  - id: porch-lights
    alias: Porch lights
    triggers: []
    actions: []
  - alias: No ID
    triggers: []
    actions: []`;
  const data = await project({
    async list(path) {
      return path === "packages"
        ? [{ name: "door.yaml", directory: false }]
        : [
            { name: "configuration.yaml", directory: false },
            { name: "packages", directory: true },
          ];
    },
    async read(path) {
      return files[path];
    },
  });

  const calls: string[] = [];
  const state = { fresh: true, known: true, after: () => {}, cancelled: false };
  const remote = {
    client: {
      async request(command: string, payload: unknown) {
        calls.push(command);
        assert.deepEqual(payload, { entity_id: id });
        state.after();
        return {
          entity_id: id,
          unique_id: key,
          platform,
          config_entry_id: null,
        };
      },
    },
  } as unknown as Remote;
  workspace.isTrusted = true;
  workspace.workspaceFolders = [folder("home")];
  const summaries: string[] = [];
  const home = {
    async entities() {
      if (!state.known) return [];
      return [{ id, editable }];
    },
    async targets() {
      return {
        lookup: () =>
          state.known ? { id, integrations: [platform] } : undefined,
      };
    },
  } as unknown as HomeData;
  const doc = {
    uri: { scheme: "file" },
    text: "entity_id: " + id,
    blueprintInput: false,
    version: 1,
    getText: () => doc.text,
    offsetAt: () => doc.text.indexOf(id) + 2,
  };
  const provider = entityNavigation(
    {
      async forFolder() {
        return { data, current: () => state.fresh, secrets: undefined! };
      },
    },
    () => true,
    () => remote,
    async () => ({
      data: home,
      current: () => true,
      text: doc.text,
      start: 0,
      blueprintInput: doc.blueprintInput,
    }),
    fallback
      ? (session, entity) => {
          assert.equal(session, remote);
          summaries.push(entity.id);
          return { uri: "summary" } as any;
        }
      : undefined,
    resolveInput,
  ) as any;
  const find = () =>
    provider.provider.provideDefinition(
      doc,
      {},
      {
        get isCancellationRequested() {
          return state.cancelled;
        },
      },
    );
  return {
    find,
    doc,
    summaries,
    data,
    calls,
    state,
    open: () => provider.find(remote, home, id),
  };
}

test("F12 follows a renamed entity to its package declaration", async () => {
  const { find, calls } = await host();
  const result = await find();
  assert.equal(result.uri, "/home/packages/door.yaml");
  assert.deepEqual(
    { ...result.range },
    { line: 4, column: 19, endLine: 4, endColumn: 23 },
  );
  assert.deepEqual(calls, ["config/entity_registry/get"]);
});
test("no registry requests for unknown targets, incomplete projects or untrusted workspaces", async () => {
  const { find, calls, state, data } = await host();
  state.known = false;
  assert.equal(await find(), undefined);
  state.known = true;
  data.limited = true;
  assert.equal(await find(), undefined);
  data.limited = false;
  workspace.isTrusted = false;
  assert.equal(await find(), undefined);
  assert.deepEqual(calls, []);
});
test("duplicate definitions and stale registry answers never pick a file", async () => {
  const { find, state } = await host();
  workspace.workspaceFolders.push(folder("other"));
  assert.equal(await find(), undefined);
  workspace.workspaceFolders.pop();
  state.after = () => {
    state.fresh = false;
  };
  assert.equal(await find(), undefined);
  state.fresh = true;
  state.after = () => {
    workspace.workspaceFolders = [];
  };
  assert.equal(await find(), undefined);
});

test("F12 and the sidebar follow renamed helpers and scenes to the same YAML", async () => {
  for (const [id, platform, key, line] of [
    ["input_boolean.renamed", "input_boolean", "lighting", 7],
    ["scene.renamed", "homeassistant", "night", 9],
  ] as const) {
    const { find, open } = await host(id, platform, key, false);
    const location = await find();
    assert.equal(location?.range.line, line);
    const found = await open();
    assert.deepEqual(found.location, location);
    workspace.isTrusted = false;
    assert.equal(found.current(), false);
  }
});
test("storage helpers, absent states and different platforms cannot claim a YAML declaration", async () => {
  for (const editable of [true, undefined]) {
    const { find, calls } = await host(
      "input_boolean.light",
      "input_boolean",
      "lighting",
      editable,
    );
    assert.equal(await find(), undefined);
    assert.deepEqual(calls, []);
  }
  const { open } = await host("scene.renamed", "hue", "night");
  assert.equal(await open(), undefined);
});

test("F12 prefers YAML and offers a read-only summary without a linked project", async () => {
  const h = await host(undefined, undefined, undefined, undefined, true);
  assert.equal((await h.find()).uri, "/home/packages/door.yaml");
  assert.deepEqual(h.summaries, []);
  workspace.workspaceFolders = [];
  assert.equal((await h.find()).uri, "summary");
  h.state.known = false;
  assert.equal(await h.find(), undefined);
  h.state.known = true;
  h.state.cancelled = true;
  assert.equal(await h.find(), undefined);
  h.state.cancelled = false;
  workspace.isTrusted = false;
  assert.equal(await h.find(), undefined);
  assert.deepEqual(h.summaries, ["binary_sensor.renamed"]);
});

test("F12 follows a renamed automation by registry identity to its local ID", async () => {
  const h = await host("automation.renamed", "automation", "porch-lights");
  const location = await h.find();
  assert.equal(location?.uri, "/home/packages/door.yaml");
  assert.deepEqual(
    { ...location.range },
    {
      line: 13,
      column: 8,
      endLine: 13,
      endColumn: 20,
    },
  );
  assert.deepEqual(h.calls, ["config/entity_registry/get"]);
});

test("automation navigation requires a unique literal ID and the automation platform", async () => {
  for (const [platform, key] of [
    ["automation", ""],
    ["automation", "no_id"],
    ["automation", "No ID"],
    ["other", "porch-lights"],
  ]) {
    const h = await host("automation.no_id", platform, key);
    assert.equal(await h.find(), undefined);
  }
  const duplicate = await host(
    "automation.renamed",
    "automation",
    "porch-lights",
  );
  workspace.workspaceFolders.push(folder("other"));
  assert.equal(await duplicate.find(), undefined);
});

test("discard a stale automation registry answer after a file or project change", async () => {
  for (const change of ["file", "project"]) {
    const h = await host("automation.renamed", "automation", "porch-lights");
    h.state.after = () => {
      if (change === "file") h.doc.version++;
      else h.state.fresh = false;
    };
    assert.equal(await h.find(), undefined);
    assert.deepEqual(h.calls, ["config/entity_registry/get"]);
  }
});

test("managed automation references stay with the home document provider", async () => {
  const h = await host(
    "automation.renamed",
    "automation",
    "porch-lights",
    undefined,
    true,
  );
  h.doc.uri.scheme = "spook";
  assert.equal(await h.find(), undefined);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.summaries, []);
});

function blueprintHost(resolve: ResolveInput) {
  return host(
    "binary_sensor.renamed",
    "template",
    "hall-door",
    undefined,
    true,
    resolve,
  );
}

const instance =
  "use_blueprint:\n  path: test.yaml\n  input:\n    door: binary_sensor.renamed";

test("a blueprint text input named entity_id has no entity definition", async () => {
  const resolved: string[] = [];
  const h = await blueprintHost(async (_doc, _position, source) => {
    resolved.push(source.text);
    return undefined;
  });
  h.doc.blueprintInput = true;
  assert.equal(await h.find(), undefined);
  assert.deepEqual(resolved, ["entity_id: binary_sensor.renamed"]);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.summaries, []);
});

test("ordinary entity references take precedence and blueprint inputs reuse YAML and summary navigation", async () => {
  const resolved: string[] = [];
  const h = await blueprintHost(async (doc, position, source, current) => {
    assert.equal(doc.getText(), instance);
    assert.equal(
      doc.offsetAt(position),
      instance.indexOf("binary_sensor.") + 2,
    );
    assert.ok(current());
    resolved.push(source.text);
    return "binary_sensor.renamed";
  });
  assert.equal((await h.find()).uri, "/home/packages/door.yaml");
  assert.deepEqual(resolved, []);
  h.doc.text = instance;
  assert.equal((await h.find()).uri, "/home/packages/door.yaml");
  assert.deepEqual(h.summaries, []);
  workspace.workspaceFolders = [];
  assert.equal((await h.find()).uri, "summary");
  assert.deepEqual(h.summaries, ["binary_sensor.renamed"]);
  assert.deepEqual(resolved, [instance, instance]);
});

test("cancelled or stale input lookups cannot read the registry or create a summary", async () => {
  for (const reason of ["edit", "trust", "cancel"]) {
    const seen: boolean[] = [];
    const h = await blueprintHost(async (_doc, _position, _source, current) => {
      seen.push(current());
      await Promise.resolve();
      if (reason === "edit") h.doc.version++;
      if (reason === "trust") workspace.isTrusted = false;
      if (reason === "cancel") h.state.cancelled = true;
      seen.push(current());
      return "binary_sensor.renamed";
    });
    h.doc.text = instance;
    assert.equal(await h.find(), undefined);
    assert.deepEqual(seen, [true, false]);
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.summaries, []);
  }
});

async function scriptHost() {
  const files: Record<string, string> = {
    "configuration.yaml": `script indoor:
  welcome:
    alias: Evening
    sequence: []
  repeated:
    sequence: []
script outdoor: !include_dir_named scripts`,
    "scripts/goodbye.yaml": "alias: Welcome\nsequence: []",
    "scripts/repeated.yaml": "sequence: []",
  };
  const data = await project({
    async read(path) {
      return files[path];
    },
    async list(path) {
      return path === "scripts"
        ? [
            { name: "goodbye.yaml", directory: false },
            { name: "repeated.yaml", directory: false },
          ]
        : [
            { name: "configuration.yaml", directory: false },
            { name: "scripts", directory: true },
          ];
    },
  });
  const state = { fresh: true, after: () => {}, remote: {} as Remote };
  const remote = state.remote;
  workspace.isTrusted = true;
  workspace.workspaceFolders = [folder("home")];
  const navigation = entityNavigation(
    {
      async forFolder() {
        state.after();
        return { data, current: () => state.fresh, secrets: undefined! };
      },
    },
    () => true,
    () => state.remote,
    async () => undefined,
  );
  return {
    data,
    state,
    find: (action: string, current?: () => boolean) =>
      navigation.findScript(remote, action, current),
  };
}

test("explicit script navigation uses the full action key for dictionary and named directory definitions", async () => {
  const { find } = await scriptHost();
  const dictionary = await find("script.welcome");
  assert.ok(dictionary && dictionary.current());
  assert.equal(dictionary.location.uri, "/home/configuration.yaml");
  assert.deepEqual(
    { ...dictionary.location.range },
    { line: 1, column: 2, endLine: 1, endColumn: 9 },
  );
  const named = await find("script.goodbye");
  assert.ok(named && named.current());
  assert.equal(named.location.uri, "/home/scripts/goodbye.yaml");
  assert.deepEqual(
    { ...named.location.range },
    { line: 0, column: 0, endLine: 0, endColumn: 0 },
  );
  workspace.workspaceFolders = [];
  assert.equal(named.current(), false);
  assert.equal(dictionary.current(), false);
});

test("explicit script navigation rejects guessed, missing and duplicate action keys", async () => {
  const { find } = await scriptHost();
  for (const key of [
    "welcome",
    "automation.welcome",
    "script.evening",
    "script.missing",
    "script.repeated",
  ])
    assert.equal(await find(key), undefined, key);
  workspace.workspaceFolders.push(folder("other"));
  assert.equal(await find("script.welcome"), undefined);
});

test("stale folders, incomplete projects and cancelled script lookups cannot select a definition", async () => {
  for (const change of [
    "replace",
    "stale",
    "limited",
    "switch",
    "cancel",
    "trust",
  ]) {
    const { state, data, find } = await scriptHost();
    let active = true;
    state.after = () => {
      if (change === "replace")
        workspace.workspaceFolders = [folder("replacement")];
      if (change === "stale") state.fresh = false;
      if (change === "limited") data.limited = true;
      if (change === "switch") state.remote = {} as Remote;
      if (change === "cancel") active = false;
      if (change === "trust") workspace.isTrusted = false;
    };
    assert.equal(await find("script.welcome", () => active), undefined, change);
  }
});
