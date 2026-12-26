import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { studioHome } from "../../src/connection/home.ts";
import {
  hasPanel,
  panelLink,
  xrayLink,
} from "../../src/connection/panel-link.ts";
import type { EditorClient } from "../../src/protocol/client.ts";

const base = "https://home.example.test/ha";
const device = "1234567890abcdef1234567890abcdef";
const repository = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, repository), "utf8");

// Without the panel in this test, a page that moves there breaks the link here
// and nobody notices.
test("X-ray links lead to a page that Spook's panel has", () => {
  const [, path] = read("custom_components/spook/frontend/panel.py").match(
    /^PANEL_URL_PATH: Final = "([^"]+)"$/m,
  )!;
  const moved = read("frontend/panel/src/routes.ts");
  assert.doesNotMatch(moved, /"\/xray/, "X-ray moved to another address");

  const items = [
    ["entity", "light.hall", "entity/[entity].vue"],
    ["entity", "automation.hall", "place/[place].vue"],
    ["entity", "script.hall", "place/[place].vue"],
    ["device", device, "device/[device].vue"],
  ] as const;
  for (const [kind, id, file] of items) {
    const page = "frontend/panel/src/pages/xray/" + file;
    assert.ok(existsSync(new URL(page, repository)), page);
    const [route] = file.split("/");
    assert.equal(
      xrayLink(base, { kind, id }),
      `${base}/${path}/xray/${route}/${id}`,
    );
  }
});

test("what Spook leaves alone leads to where the panel sets it", () => {
  assert.equal(
    panelLink(base, { rule: "automation_unknown_entity_references" }),
    base + "/spook/repairs/checks?rule=automation_unknown_entity_references",
  );
  assert.equal(
    panelLink(base, "skipped"),
    base + "/spook/settings?section=skipped",
  );
  assert.throws(() => panelLink(studioHome, "skipped"));

  const pages = "frontend/panel/src/pages/";
  assert.match(read(pages + "settings.vue"), /key: "skipped"/);
  assert.match(read("frontend/panel/src/routes.ts"), /"\/repairs\/checks"/);
});

test("X-ray links reject invalid IDs and the Studio profile sentinel", () => {
  for (const id of ["../light.hall", "light.hall?extra", "light."])
    assert.throws(() => xrayLink(base, { kind: "entity", id }));
  assert.throws(() => xrayLink(base, { kind: "device", id: "light.hall" }));
  assert.throws(() =>
    xrayLink(studioHome, { kind: "entity", id: "light.hall" }),
  );
});

test("the panel is only there when Home Assistant names it", async () => {
  const there = (answer: () => unknown) =>
    hasPanel({
      request: async () => answer(),
    } as unknown as Pick<EditorClient, "request">);
  assert.equal(await there(() => ({ spook: { url_path: "spook" } })), true);
  assert.equal(await there(() => ({ config: {} })), false);
  assert.equal(
    await there(() => {
      throw new Error("lost");
    }),
    false,
  );
});
