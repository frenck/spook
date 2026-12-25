import assert from "node:assert/strict";
import test from "node:test";

import { dashboardLink } from "../../../src/editor/dashboards/dashboard-link.ts";
import {
  Draft,
  type EditorAPI,
  type ManagedDocument,
} from "../../../src/editor/drafts/draft.ts";

const item: ManagedDocument = {
  key: "my-home",
  ownership: "managed",
  revision: "v1",
  config: { views: [{ path: "café" }] },
};
const draft = new Draft(
  "https://example.org/ha/",
  { kind: "dashboard", id: "my-home" },
  item,
);
function api(saved: ManagedDocument): EditorAPI {
  return {
    async open(home, ref) {
      assert.equal(home, draft.home);
      assert.deepEqual(ref, draft.ref);
      return saved;
    },
    async choose() {
      throw Error("unexpected picker");
    },
    async save() {
      throw Error("unexpected write");
    },
  };
}

test("view links preserve the home base path and omit unpublished content", async () => {
  const text = "views: [{path: café, title: private}]";
  assert.deepEqual(
    await dashboardLink(draft, text, text.indexOf("private"), api(item)),
    { url: "https://example.org/ha/my-home/caf%C3%A9", view: true },
  );
});

test("disconnected or removed view opens the root, never a draft destination", async () => {
  const text = draft.text;
  for (const source of [
    undefined,
    api({ ...item, revision: "v2", config: { views: [] } }),
  ])
    assert.deepEqual(
      await dashboardLink(draft, text, text.indexOf("café"), source),
      { url: "https://example.org/ha/my-home", view: false },
    );
  await assert.rejects(
    dashboardLink(draft, text, 0, api({ ...item, key: "different" })),
    /different dashboard/,
  );
});

test("reject non-dashboard and unsafe root destinations", async () => {
  for (const id of [
    "//example.com",
    "../other",
    "a?token=bad",
    "javascript:bad",
  ])
    await assert.rejects(
      dashboardLink(
        new Draft(draft.home, { kind: "dashboard", id }, item),
        "",
        0,
      ),
    );
  await assert.rejects(
    dashboardLink(
      new Draft(draft.home, { kind: "script", id: "script.test" }, item),
      "",
      0,
    ),
  );
});

test("managed view links use the browser base with its path prefix", async () => {
  const text = draft.text;
  assert.deepEqual(
    await dashboardLink(
      draft,
      text,
      text.indexOf("café"),
      api(item),
      "https://proxy.example.net/home/ha/",
    ),
    {
      url: "https://proxy.example.net/home/ha/my-home/caf%C3%A9",
      view: true,
    },
  );
});
