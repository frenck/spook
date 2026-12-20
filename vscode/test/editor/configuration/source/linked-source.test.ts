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

async function host(extra = "") {
  const files: Record<string, string> = {
    "configuration.yaml":
      "automation: !include rules.yaml\nscript: !include scripts.yaml\n" +
      extra,
    "rules.yaml": "- id: 0012\n  alias: lights",
    "scripts.yaml": "lights:\n  sequence: []",
    "wall.yaml": "views: []",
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
    () => remote,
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
