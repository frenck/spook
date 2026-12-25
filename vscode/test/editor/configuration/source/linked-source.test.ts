import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Uri, WorkspaceFolder } from "vscode";

import type { Remote } from "../../../../src/connection/session.ts";
import { project } from "../../../../src/editor/configuration/project.ts";
import { folder } from "../configuration-host.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace = {};
  export const Uri = { joinPath: (uri, ...parts) => {
    const path = [uri.path, ...parts].join("/");
    return { ...uri, path, toString: () => path };
  } };
  export const FileType = {};
  export class FileSystemError extends Error {}
  export class Range { constructor(line, character) { this.start = {line, character}; } }
  export class Location { constructor(uri, range) { Object.assign(this, {uri, range}); } }
`);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const { workspace } = await import(api);
const { linkedSource } =
  await import("../../../../src/editor/configuration/source/linked-source.ts");
hooks.deregister();

const remote = { home: "house" } as Remote;
const script = { kind: "script", id: "script.renamed" } as const;
const automation = { kind: "automation", id: "automation.lights" } as const;

async function host(extra = "", current = remote) {
  const files: Record<string, string> = {
    "configuration.yaml":
      "automation: !include rules.yaml\nscript: !include scripts.yaml\n" +
      extra,
    "rules.yaml": "- id: 0012\n  alias: lights",
    "scripts.yaml": "lights:\n  sequence: []",
    "wall.yaml": "views: []",
    "evening.yaml":
      "- name: Old name\n  id: 9876543210987654321\n  entities: {}",
  };
  const data = await project({
    async list() {
      return Object.keys(files).map((name) => ({ name, directory: false }));
    },
    async read(path) {
      return files[path];
    },
  });
  const reads: string[] = [];
  workspace.isTrusted = true;
  workspace.workspaceFolders = [
    folder("house"),
    folder("other"),
    folder("mounted", "spook"),
  ];
  workspace.getWorkspaceFolder = (uri: Uri) =>
    workspace.workspaceFolders.find((root: WorkspaceFolder) =>
      uri.path.startsWith(root.uri.path + "/"),
    );
  const find = linkedSource(
    {
      async forFolder(root) {
        reads.push(root.name);
        return { data, current: () => true, secrets: undefined! };
      },
    },
    (root) => root.name !== "other",
    () => current,
  );
  return { find, reads, data };
}

test("only exact indexed keys and automation configuration IDs in linked files", async () => {
  const { find, reads } = await host();
  assert.equal(
    (await find(remote, script, "lights"))?.uri.toString(),
    "/house/scripts.yaml",
  );
  assert.deepEqual(reads, ["house"]);
  assert.equal(await find(remote, script), undefined);
  const hit = await find(remote, automation, "0012");
  assert.equal(hit?.uri.toString(), "/house/rules.yaml");
  assert.deepEqual(hit?.range.start, { line: 1, character: 9 });
  for (const id of [undefined, "lights", "12", automation.id])
    assert.equal(await find(remote, automation, id), undefined);
});

test("declines duplicates within and across roots and incomplete scans", async () => {
  const duplicate = await host("script more: {lights: {sequence: []}}");
  assert.equal(await duplicate.find(remote, script, "lights"), undefined);
  const { find, data } = await host();
  workspace.workspaceFolders.push(folder("copy"));
  assert.equal(await find(remote, script, "lights"), undefined);
  workspace.workspaceFolders.pop();
  data.limited = true;
  assert.equal(await find(remote, script, "lights"), undefined);
});

test("checks session, trust and changes to links during lookup", async () => {
  const { find, reads } = await host();
  assert.equal(await find({ ...remote }, script, "lights"), undefined);
  workspace.isTrusted = false;
  assert.equal(await find(remote, script, "lights"), undefined);
  assert.deepEqual(reads, []);
  workspace.isTrusted = true;
  const pending = find(remote, script, "lights");
  workspace.workspaceFolders = [];
  assert.equal(await pending, undefined);
});

test("open a declared dashboard in a remote workspace only when unique", async () => {
  const { find } = await host(
    "lovelace:\n  dashboards:\n    wall-panel:\n      mode: yaml\n      filename: wall.yaml\n",
  );
  workspace.workspaceFolders = [folder("remote", "vscode-remote")];
  const dashboard = { kind: "dashboard", id: "wall-panel" } as const;
  assert.equal(
    (await find(remote, dashboard))?.uri.toString(),
    "/remote/wall.yaml",
  );
  workspace.workspaceFolders.push(folder("copy"));
  assert.equal(await find(remote, dashboard), undefined);
});

test("a new owner during lookup blocks stale script and automation locations", async () => {
  const { find } = await host();
  const scriptHit = find(remote, script, "lights");
  const automationHit = find(remote, automation, "0012");
  workspace.getWorkspaceFolder = () => folder("other");
  assert.equal(await scriptHit, undefined);
  assert.equal(await automationHit, undefined);
});

test("recheck the remote root after resolving a dashboard declaration", async () => {
  const { find, data } = await host(
    "lovelace:\n  dashboards:\n    wall-panel:\n      mode: yaml\n      filename: wall.yaml\n",
  );
  workspace.workspaceFolders = [folder("remote", "vscode-remote")];
  const resolve = data.dashboardSource;
  data.dashboardSource = async (id) => {
    const source = await resolve(id);
    workspace.getWorkspaceFolder = () => undefined;
    return source;
  };
  assert.equal(
    await find(remote, { kind: "dashboard", id: "wall-panel" }),
    undefined,
  );
});

const scene = { kind: "scene", id: "scene.renamed" } as const;
const sceneId = "9876543210987654321";
const registry = {
  entity_id: scene.id,
  platform: "homeassistant",
  unique_id: sceneId,
  config_entry_id: null,
};
const scenes = "scene: !include evening.yaml\n";

function sceneHome(response: unknown = registry) {
  return {
    ...remote,
    client: {
      async request(type: string, args: unknown) {
        assert.equal(type, "config/entity_registry/get");
        assert.deepEqual(args, { entity_id: scene.id });
        if (response instanceof Error) throw response;
        return response;
      },
    },
  } as unknown as Remote;
}

test("scene locations use exact registry identities in includes and packages even after renames", async () => {
  const home = sceneHome();
  const { find } = await host(scenes, home);
  const hit = await find(home, scene, sceneId);
  assert.equal(hit?.uri.toString(), "/house/evening.yaml");
  assert.deepEqual(hit?.range.start, { line: 1, character: 6 });
  const packaged = await host(
    `homeassistant:\n  packages:\n    movies:\n      scene:\n        - id: "${sceneId}"\n          name: Movie\n          entities: {}\n`,
    home,
  );
  assert.equal(
    (await packaged.find(home, scene))?.uri.toString(),
    "/house/configuration.yaml",
  );
});

test("scenes reject missing or stale identities, other integrations and ambiguous definitions", async () => {
  for (const response of [
    new Error("Missing row"),
    null,
    { ...registry, entity_id: "scene.other" },
    { ...registry, platform: "hue" },
    { ...registry, config_entry_id: "foreign" },
    { ...registry, unique_id: "other" },
  ]) {
    const home = sceneHome(response);
    const { find, reads } = await host(scenes, home);
    assert.equal(await find(home, scene, sceneId), undefined);
    assert.deepEqual(reads, []);
  }
  const home = sceneHome();
  const duplicate = await host(
    scenes + `scene more: [{id: "${sceneId}", name: Other, entities: {}}]`,
    home,
  );
  assert.equal(await duplicate.find(home, scene), undefined);
  const { find } = await host(scenes, home);
  workspace.workspaceFolders.push(folder("copy"));
  assert.equal(await find(home, scene), undefined);
});

test("losing trust or removing a linked folder during scene lookup prevents reading local files", async () => {
  const home = sceneHome();
  const { find, reads } = await host(scenes, home);
  const pending = find(home, scene);
  workspace.isTrusted = false;
  assert.equal(await pending, undefined);
  assert.deepEqual(reads, []);
  workspace.isTrusted = true;
  const removed = find(home, scene);
  workspace.workspaceFolders = [];
  assert.equal(await removed, undefined);
  assert.deepEqual(reads, []);
});
