import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { Remote } from "../../../../src/connection/session.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import { project } from "../../../../src/editor/configuration/project.ts";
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
const { registerTemplateNavigation } =
  await import("../../../../src/editor/navigation/template/navigation.ts");
hooks.deregister();

async function host() {
  const files: Record<string, string> = {
    "configuration.yaml":
      "homeassistant:\n  packages: !include_dir_named packages",
    "packages/door.yaml":
      "template:\n  - unique_id: hall\n    binary_sensor:\n      - name: Front door\n        unique_id: door\n        state: '{{ true }}'",
  };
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
  const id = "binary_sensor.renamed";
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
          unique_id: "hall-door",
          platform: "template",
          config_entry_id: null,
        };
      },
    },
  } as unknown as Remote;
  workspace.isTrusted = true;
  workspace.workspaceFolders = [folder("home")];
  const home = {
    async targets() {
      return {
        lookup: () =>
          state.known ? { id, integrations: ["template"] } : undefined,
      };
    },
  } as unknown as HomeData;
  const text = "entity_id: " + id;
  const provider = registerTemplateNavigation(
    {
      async forFolder() {
        return { data, current: () => state.fresh, secrets: undefined! };
      },
    },
    () => true,
    () => remote,
    async () => ({ data: home, current: () => true, text, start: 0 }),
  ) as any;
  const find = () =>
    provider.provideDefinition(
      { version: 1, offsetAt: () => text.indexOf(id) + 2 },
      {},
      {
        get isCancellationRequested() {
          return state.cancelled;
        },
      },
    );
  return { find, data, calls, state };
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
