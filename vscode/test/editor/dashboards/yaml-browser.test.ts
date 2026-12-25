import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { studioHome } from "../../../src/connection/home.ts";
import type { Remote } from "../../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, env = {}, Uri = { parse: value => value };
  export const workspace = { isTrusted: true };
  export const window = {
    setStatusBarMessage() {}, showWarningMessage() {}, showInformationMessage() {}
  };
`);
const { commands, env, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { showYamlDashboard } =
  await import("../../../src/editor/dashboards/yaml-browser.ts");
hooks.deregister();

type Show = Parameters<typeof showYamlDashboard>;
const base = "https://home.test/prefix/";
const id = "kitchen-panel";
const path = "dashboards/kitchen.yaml";
const browser = "workbench.action.browser.open";

function host() {
  const dispatched: [string, string][] = [];
  const text = "views:\n  - path: home\n  - path: café\n    title: Private\n";
  const folder = { uri: { toString: () => "file:///config" } };
  const doc = {
    uri: {
      scheme: "file",
      path: "/config/" + path,
      toString: () => "file:///config/" + path,
    },
    isClosed: false,
    isDirty: false,
    version: 1,
    getText: () => text,
    offsetAt: (offset: number) => offset,
  };
  window.activeTextEditor = {
    document: doc,
    selection: { active: text.indexOf("Private") },
  };
  workspace.getConfiguration = () => ({ get: () => base });
  env.clipboard = {
    writeText: async (url: string) => dispatched.push(["copy", url]),
  };
  env.openExternal = async (url: string) => {
    dispatched.push(["external", url]);
    return true;
  };
  const state = {
    mode: "yaml",
    linked: true,
    valid: true,
    afterList: () => {},
    afterDiscovery: () => {},
  };
  const remote = {
    home: studioHome,
    address: studioHome,
    client: {
      result: { capabilities: ["dashboard.open"] },
      async request(type: string) {
        assert.equal(type, "lovelace/dashboards/list");
        state.afterList();
        return [{ url_path: id, mode: state.mode, title: "Kitchen" }];
      },
    },
  } as unknown as Remote;
  let current: Remote | undefined = remote;
  commands.getCommands = async () => {
    state.afterDiscovery();
    return [browser];
  };
  commands.executeCommand = async (name: string, options: { url: string }) => {
    dispatched.push([name, options.url]);
  };
  const projects = {
    async get(document: unknown) {
      assert.equal(document, doc);
      return {
        folder,
        path,
        data: {
          dashboardId: (file: string) => (file === path ? id : undefined),
        },
        current: () => state.valid,
      };
    },
  } as unknown as Show[1];
  const linked = {
    linked: (root: unknown) => root === folder && state.linked,
    async source(home: unknown, ref: unknown) {
      assert.equal(home, remote);
      assert.deepEqual(ref, { kind: "dashboard", id });
      return { uri: doc.uri };
    },
  } as unknown as Show[2];
  return {
    dispatched,
    doc,
    state,
    disconnect: () => {
      current = undefined;
    },
    show: (where: Show[0]) =>
      showYamlDashboard(where, projects, linked, () => current),
  };
}

test("a clean linked YAML dashboard opens the named view on the public Studio URL", async () => {
  const h = host();
  await h.show("copy");
  await h.show("beside");
  const url = base + id + "/caf%C3%A9";
  assert.deepEqual(h.dispatched, [
    ["copy", url],
    [browser, url],
  ]);
});

test("a dirty YAML dashboard opens the dashboard root without its unsaved path", async () => {
  const h = host();
  h.doc.isDirty = true;
  await h.show("external");
  assert.deepEqual(h.dispatched, [["external", base + id]]);
});

test("a storage dashboard cannot stand in for the linked YAML dashboard", async () => {
  const h = host();
  h.state.mode = "storage";
  await assert.rejects(h.show("copy"), /YAML/i);
  assert.deepEqual(h.dispatched, []);
});

test("discard stale results after listing dashboards or discovering browser commands", async () => {
  for (const step of ["afterList", "afterDiscovery"] as const) {
    for (const reason of ["home", "link", "source"]) {
      const h = host();
      let reached = false;
      h.state[step] = () => {
        reached = true;
        if (reason === "home") h.disconnect();
        if (reason === "link") h.state.linked = false;
        if (reason === "source") h.state.valid = false;
      };
      await h.show("beside");
      assert.ok(reached, step);
      assert.deepEqual(h.dispatched, [], step + " " + reason);
    }
  }
});

test("a failed integrated browser cannot fall back externally after disconnect", async () => {
  const h = host();
  let attempted = false;
  commands.executeCommand = async () => {
    attempted = true;
    h.disconnect();
    throw new Error("Unsupported browser");
  };
  await h.show("beside");
  assert.ok(attempted);
  assert.deepEqual(h.dispatched, []);
});
