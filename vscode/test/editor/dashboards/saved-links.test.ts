import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import { savedLinks } from "../../../src/editor/dashboards/saved-links.ts";

const path = "/my-home/café";
const current = () => true;
const empty = { files: [], truncated: false };

function dashboard(id: string, destination = path) {
  return {
    id,
    key: id,
    kind: "dashboard",
    revision: "saved",
    config: {
      views: [{ subview: true, back_path: destination }],
    },
  };
}

function fixture(files: unknown[], truncated = false) {
  const calls: unknown[] = [];
  const remote = {
    client: {
      result: { capabilities: ["editor.search"] },
      async request(type: string, fields: unknown) {
        calls.push([type, fields]);
        return { files, truncated };
      },
    },
  } as unknown as Remote;
  return { calls, remote };
}

test("only exact navigation references in saved dashboards survive text search", async () => {
  const { calls, remote } = fixture([
    dashboard("first-wall", path + "#popup"),
    dashboard("encoded", "/my-home/caf%c3%a9#popup"),
    dashboard("other-wall", path + "-extra"),
    { ...dashboard("script"), kind: "script", id: "script.other" },
    { ...dashboard("generated"), config: { strategy: {}, title: path } },
    { ...dashboard("title"), config: { views: [{ title: path }] } },
    {
      ...dashboard("second-wall"),
      config: {
        views: [
          {
            cards: [
              {
                type: "button",
                tap_action: {
                  action: "navigate",
                  navigation_path: path + "?light=1",
                },
              },
              { type: "area", navigation_path: path },
            ],
          },
        ],
      },
    },
  ]);
  const result = await savedLinks(remote, path, current);
  assert.deepEqual(calls, [["spook/editor/search", { query: "/my-home/" }]]);
  assert.equal(result.truncated, false);
  assert.deepEqual(
    result.files.map((file) => file.ref.id),
    ["first-wall", "encoded", "second-wall"],
  );
  assert.match(result.files[0].text, /back_path:/);
});

test("root references exclude child views and preserve partial search status", async () => {
  const { remote } = fixture(
    [dashboard("root", "/my-home"), dashboard("view")],
    true,
  );
  const result = await savedLinks(remote, "/my-home", current);
  assert.deepEqual(
    result.files.map((file) => file.key),
    ["root"],
  );
  assert.equal(result.truncated, true);
});

test("skip unsupported, stale and invalid searches without sending a query", async () => {
  const { calls, remote } = fixture([]);
  for (const value of [
    "",
    "relative",
    "//home",
    "/home/",
    "/home/../file",
    "/home#x",
    "/home?token=private",
    "/home/{{view}}",
    "/home/hass-unused-entities",
    "/" + "a".repeat(200),
  ]) {
    assert.deepEqual(await savedLinks(remote, value, current), empty, value);
  }
  assert.deepEqual(await savedLinks(remote, path, () => false), empty);
  remote.client.result.capabilities = [];
  assert.deepEqual(await savedLinks(remote, path, current), empty);
  assert.deepEqual(calls, []);
});

test("discard a response if the editor changed during the search", async () => {
  const { remote, calls } = fixture([dashboard("first")], true);
  let live = true;
  const pending = savedLinks(remote, path, () => live);
  live = false;
  assert.deepEqual(await pending, empty);
  assert.equal(calls.length, 1);
});

test("invalid or ambiguous document identities and failed searches are partial", async () => {
  const partial = { files: [], truncated: true };
  for (const files of [
    [dashboard("first"), dashboard("first")],
    [dashboard("../escape")],
    [{ ...dashboard("first"), key: "different" }],
  ]) {
    assert.deepEqual(
      await savedLinks(fixture(files).remote, path, current),
      partial,
    );
  }
  const { remote } = fixture([]);
  remote.client.request = async () => {
    throw new Error("offline");
  };
  assert.deepEqual(await savedLinks(remote, path, current), partial);
});

test("dashboard link limits count Unicode code points", async () => {
  const route = "/my-home/" + "𐐀".repeat(191);
  const { remote } = fixture([dashboard("first-wall", route)]);
  assert.equal((await savedLinks(remote, route, current)).files.length, 1);
  assert.deepEqual(await savedLinks(remote, route + "x", current), empty);
});
