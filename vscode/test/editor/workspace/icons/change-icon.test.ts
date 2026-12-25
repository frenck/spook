import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext, TextDocument, Uri } from "vscode";

import type { Remote } from "../../../../src/connection/session.ts";
import { Draft } from "../../../../src/editor/drafts/draft.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(
    "export const window={}, commands={}; export function chooseDocumentIcon(...args){ return window.pick(...args); }",
  );
const { window, commands } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode" || name === "../../icons/icon-picker.ts"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { registerIconChange, pickDashboardIcon } =
  await import("../../../../src/editor/workspace/icons/change-icon.ts");
hooks.deregister();

const expected = {
  entity_id: "script.welcome",
  key: "welcome",
  registry_id: "entry",
  revision: "abc",
  current: "mdi:moon",
};
const ref = { kind: "script", id: expected.entity_id };
const dashboardUri = {} as Uri;
const dashboard = { kind: "dashboard" } as Draft;

function fixture() {
  let run!: (source?: unknown) => Promise<boolean | undefined>;
  commands.registerCommand = (id: string, handler: typeof run) => {
    assert.equal(id, "spook.changeIcon");
    run = handler;
  };
  const calls: unknown[] = [],
    errors: string[] = [],
    statuses: string[] = [];
  const responses = {
    options: { ...expected } as unknown,
    change: { entity_id: ref.id, icon: "mdi:sun" } as unknown,
  };
  const remote = {
    name: "My home",
    home: "https://example.test/ha/",
    address: "https://example.test/ha/",
    client: {
      result: { capabilities: ["editor.change_icon"] },
      async request(type: string, fields: unknown) {
        calls.push([type, fields]);
        if (type === "spook/editor/icon_options") return responses.options;
        assert.equal(type, "spook/editor/change_icon");
        if (responses.change instanceof Error) throw responses.change;
        return responses.change;
      },
    },
  } as unknown as Remote;
  const draft = {
    ref,
    home: remote.home,
    key: expected.key,
    revision: expected.revision,
  } as Draft;
  let active: Remote | undefined = remote;
  window.activeTextEditor = { document: { uri: {} } };
  window.showInformationMessage = () => {};
  window.showErrorMessage = (message: string) => errors.push(message);
  window.setStatusBarMessage = (message: string) => statuses.push(message);
  const data = {} as HomeData;
  window.pick = () => "mdi:sun";
  const dashboards: unknown[] = [];
  registerIconChange(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => active,
    (uri) => (uri === dashboardUri ? dashboard : draft),
    () => data,
    async (source) => void dashboards.push(source),
  );
  return {
    run,
    remote,
    draft,
    calls,
    responses,
    errors,
    statuses,
    data,
    dashboards,
    disconnect() {
      active = undefined;
    },
  };
}

test("Explorer picks from the registry override and returns true for a confirmed change", async () => {
  const { run, remote, data, calls, statuses } = fixture();
  window.pick = (
    home: HomeData,
    title: string,
    icon: string,
    current: () => boolean,
  ) => {
    assert.equal(home, data);
    assert.match(title, /script\.welcome · /);
    assert.equal(icon, expected.current);
    assert.equal(current(), true);
    return "mdi:sun";
  };
  assert.equal(
    await run({ ref, remote, traceKey: expected.key, icon: "mdi:star" }),
    true,
  );
  assert.deepEqual(calls, [
    ["spook/editor/icon_options", { entity_id: ref.id }],
    ["spook/editor/change_icon", { ...expected, icon: "mdi:sun" }],
  ]);
  assert.equal(statuses.length, 1);
});

test("the active document can reset its override", async () => {
  const { run, responses, calls } = fixture();
  window.pick = () => null;
  responses.change = { entity_id: ref.id, icon: null };
  assert.equal(await run(), true);
  assert.deepEqual(calls.at(-1), [
    "spook/editor/change_icon",
    { ...expected, icon: null },
  ]);
});

test("cancelled and unchanged picks skip the write, including an already reset icon", async () => {
  for (const pick of [undefined, expected.current, null]) {
    const { run, calls, responses, errors } = fixture();
    if (pick === null) responses.options = { ...expected, current: null };
    window.pick = (_data: HomeData, _title: string, icon?: string) => {
      assert.equal(icon, pick === null ? undefined : expected.current);
      return pick;
    };
    assert.equal(await run(), undefined);
    assert.equal(calls.length, 1);
    assert.deepEqual(errors, []);
  }
});

test("malformed or stale options never open the picker", async () => {
  for (const patch of [
    { entity_id: "script.other" },
    { key: "other" },
    { revision: "old" },
    { registry_id: "" },
    { current: undefined },
    { current: 42 },
  ]) {
    const { run, responses, errors, calls } = fixture();
    responses.options = { ...expected, ...patch };
    await run();
    assert.equal(calls.length, 1);
    assert.match(errors[0], /Refresh/);
  }
  const { run, remote, calls, errors } = fixture();
  await run({ ref, remote, traceKey: "other" });
  assert.equal(calls.length, 1);
  assert.match(errors[0], /Refresh/);
});

test("a switch or save invalidates an open picker", async () => {
  for (const reason of ["switch", "save"]) {
    const { run, draft, calls, disconnect, errors } = fixture();
    window.pick = (
      _data: HomeData,
      _title: string,
      _icon: string,
      current: () => boolean,
    ) => {
      if (reason === "switch") disconnect();
      else draft.revision = "new";
      assert.equal(current(), false);
      return "mdi:sun";
    };
    assert.equal(await run(), undefined);
    assert.equal(calls.length, 1);
    assert.deepEqual(errors, []);
  }
});

test("reject another home's Explorer node and unsupported connections locally", async () => {
  const { run, remote, calls, disconnect } = fixture();
  await run({ ref, remote: { ...remote } });
  remote.client.result.capabilities.length = 0;
  await run();
  disconnect();
  await run();
  assert.deepEqual(calls, []);
});

test("dashboards take their own route, from the tree, a menu and the active editor", async () => {
  const { run, remote, dashboards, calls, errors } = fixture();
  const row = { ref: { kind: "dashboard", id: "home" }, remote };
  await run(row);
  await run(dashboardUri);
  window.activeTextEditor = { document: { uri: dashboardUri } };
  await run();
  assert.deepEqual(dashboards, [row, dashboardUri, undefined]);
  assert.deepEqual(calls, []);
  assert.deepEqual(errors, []);

  // An automation or script in the tree is not about the open dashboard.
  await run({ ref, remote, traceKey: expected.key });
  assert.equal(dashboards.length, 3);
  assert.equal(calls.length, 2);
});

test("no success or retry on conflict, interrupted write or unexpected assignment", async () => {
  for (const failure of [
    Object.assign(new Error(), { code: "conflict" }),
    new Error("offline"),
    { entity_id: ref.id, icon: null },
    { entity_id: ref.id, icon: "mdi:star" },
    { entity_id: "script.other", icon: "mdi:sun" },
  ]) {
    const { run, responses, errors, statuses, calls } = fixture();
    responses.change = failure;
    assert.equal(await run(), undefined);
    assert.equal(calls.length, 2);
    assert.match(errors[0], /Refresh/);
    assert.deepEqual(statuses, []);
  }
});

for (const outcome of ["reset", "cancel", "edited", "disconnected", "dirty"]) {
  test(`dashboard icon picker · ${outcome}`, async () => {
    const saved = {
      key: "dash-home",
      revision: "one",
      ownership: "managed" as const,
      config: { views: [] },
    };
    const draft = new Draft(
      "https://home.example/",
      { kind: "dashboard", id: saved.key },
      saved,
    );
    const doc = {
      isDirty: outcome === "dirty",
      version: 1,
      getText: () => draft.text,
    };
    const data = {} as HomeData;
    const calls: string[] = [];
    let refreshed = false;
    let active: Remote | undefined = {
      home: draft.home,
      address: draft.home,
      client: {
        result: { capabilities: ["dashboard.icon"] },
        async request(type: string, fields: unknown) {
          calls.push(type);
          if (type === "lovelace/dashboards/list")
            return [{ url_path: saved.key, mode: "storage", icon: "mdi:home" }];
          if (type === "spook/editor/open_dashboard") return saved;
          assert.equal(type, "spook/editor/dashboard_icon");
          assert.deepEqual(fields, {
            key: saved.key,
            revision: "one",
            icon: null,
          });
          return { ...saved, revision: "two" };
        },
      },
    } as unknown as Remote;
    window.setStatusBarMessage = () => {};
    window.pick = (_data: unknown, _title: string, previous: string) => {
      assert.equal(previous, "mdi:home");
      if (outcome === "edited") doc.version++;
      if (outcome === "disconnected") active = undefined;
      return outcome === "cancel" ? undefined : null;
    };
    const result = pickDashboardIcon(
      doc as TextDocument,
      draft,
      () => active,
      () => data,
      () => {
        refreshed = true;
      },
    );
    if (outcome === "dirty") await assert.rejects(result, /Save or reload/);
    else await result;
    assert.equal(
      calls.length,
      outcome === "dirty" ? 0 : outcome === "reset" ? 3 : 2,
    );
    assert.equal(refreshed, outcome === "reset");
    assert.equal(draft.revision, outcome === "reset" ? "two" : "one");
  });
}
