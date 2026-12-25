import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import {
  Draft,
  type ManagedDocument,
} from "../../../../src/editor/drafts/draft.ts";
import {
  changeDashboardIcon,
  readDashboardIcon,
} from "../../../../src/editor/workspace/icons/dashboard-icon.ts";

const home = "https://one.example/";
const saved: ManagedDocument = {
  key: "dash-home",
  revision: "one",
  ownership: "managed",
  config: { views: [] },
};
const entry = { url_path: saved.key, mode: "storage" };

function fixture(...responses: unknown[]) {
  const calls: unknown[] = [];
  const draft = new Draft(home, { kind: "dashboard", id: saved.key }, saved);
  const remote = {
    home,
    address: home,
    client: {
      result: { capabilities: ["dashboard.icon"] },
      async request(type: string, fields: unknown) {
        calls.push([type, fields]);
        const response = responses.shift();
        if (response instanceof Error) throw response;
        return response;
      },
    },
  } as unknown as Remote;
  return { draft, remote, calls };
}

test("read the exact storage override and verify its revision", async () => {
  for (const icon of ["hass:home", "custom:House", null, undefined]) {
    const { remote, draft, calls } = fixture(
      [
        { ...entry, mode: "yaml", icon: "mdi:file" },
        { ...entry, url_path: "other", icon: "mdi:star" },
        { ...entry, icon },
      ],
      saved,
    );
    assert.equal(await readDashboardIcon(remote, draft), icon ?? undefined);
    assert.deepEqual(calls, [
      ["lovelace/dashboards/list", undefined],
      ["spook/editor/open_dashboard", { url_path: saved.key }],
    ]);
  }
});

test("reject missing, replaced, unmanaged or stale dashboards", async () => {
  const missing = fixture([]);
  await assert.rejects(
    readDashboardIcon(missing.remote, missing.draft),
    /available/,
  );
  for (const change of [
    { key: "other" },
    { ownership: "file" },
    { revision: "two" },
  ]) {
    const { remote, draft } = fixture([entry], { ...saved, ...change });
    await assert.rejects(readDashboardIcon(remote, draft), {
      code: "conflict",
    });
  }
});

test("set and reset use the latest confirmed revision and preserve YAML", async () => {
  const { remote, draft, calls } = fixture(
    { ...saved, revision: "two" },
    { ...saved, revision: "three" },
  );
  const text = draft.text;
  await changeDashboardIcon(remote, draft, "mdi:home");
  await changeDashboardIcon(remote, draft, null);
  assert.deepEqual(calls, [
    [
      "spook/editor/dashboard_icon",
      { key: saved.key, revision: "one", icon: "mdi:home" },
    ],
    [
      "spook/editor/dashboard_icon",
      { key: saved.key, revision: "two", icon: null },
    ],
  ]);
  assert.equal(draft.revision, "three");
  assert.equal(draft.text, text);
  assert.equal(draft.snapshot, undefined);
});

test("guard reads and writes before contacting Home Assistant", async () => {
  const invalidations: ((context: ReturnType<typeof fixture>) => void)[] = [
    ({ remote }) => (remote.home = "other"),
    ({ remote }) => remote.client.result.capabilities.pop(),
    ({ draft }) => (draft.ref.id = "other"),
    ({ draft }) => (draft.ref.kind = "script"),
    ({ draft }) => (draft.text += "# pending"),
  ];
  for (const invalidate of invalidations) {
    const context = fixture();
    invalidate(context);
    const { remote, draft, calls } = context;
    await assert.rejects(readDashboardIcon(remote, draft));
    await assert.rejects(changeDashboardIcon(remote, draft, null));
    assert.deepEqual(calls, []);
  }
});

test("typing while the icon is saved goes on as a draft", async () => {
  const { remote, draft } = fixture({ ...saved, revision: "two" });
  const result = changeDashboardIcon(remote, draft, "mdi:home");
  draft.text += "# mine\n";
  await result;
  assert.equal(draft.revision, "two");
  assert.equal(draft.snapshot?.text, draft.text);
  assert.equal(draft.snapshot?.revision, "two");

  // Home Assistant can tell about the change before it answers.
  const early = fixture({ ...saved, revision: "two" });
  const late = changeDashboardIcon(early.remote, early.draft, "mdi:home");
  early.draft.revision = "two";
  await late;
  assert.equal(early.draft.revision, "two");
});

test("unconfirmed and failed writes leave the revision alone", async () => {
  const next = { ...saved, revision: "two" };
  for (const response of [
    null,
    { ...next, key: "other" },
    { ...next, ownership: "file" },
    { ...next, revision: "" },
    { ...next, config: null },
    Object.assign(new Error("changed"), { code: "conflict" }),
  ]) {
    const { remote, draft } = fixture(response);
    await assert.rejects(changeDashboardIcon(remote, draft, null));
    assert.equal(draft.revision, "one");
  }
});

test("a late response cannot overwrite a newer revision", async () => {
  const { remote, draft } = fixture({ ...saved, revision: "two" });
  const result = changeDashboardIcon(remote, draft, null);
  draft.revision = "three";
  await assert.rejects(result, { code: "conflict" });
  assert.equal(draft.revision, "three");
});
