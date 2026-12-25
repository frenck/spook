import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { documentIcon } from "../../../../src/editor/workspace/icons/document-icon.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const Uri={parse:value=>value};
  export class ThemeIcon {constructor(id){this.id=id}}
`);
const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, ctx);
  },
});
const { documentIcons } =
  await import("../../../../src/editor/workspace/icons/document-icons.ts");
hooks.deregister();

test("configured icons take precedence over state-specific Home Assistant defaults", () => {
  assert.equal(
    documentIcon("automation", "off", "custom:porch"),
    "custom:porch",
  );
  assert.equal(
    documentIcon("automation", "off", "http://example.test/"),
    "mdi:robot-off",
  );
  assert.equal(documentIcon("automation", "on"), "mdi:robot");
  assert.equal(documentIcon("automation", "unavailable"), "mdi:robot-confused");
  assert.equal(documentIcon("script", "on"), "mdi:script-text-play");
  assert.equal(documentIcon("script", "off"), "mdi:script-text");
  assert.equal(documentIcon("dashboard", undefined), "mdi:view-dashboard");
});

test("deduplicate sibling icons, respect the server limit and supply both themes", async () => {
  const sizes: number[] = [];
  const resolve = documentIcons(async (names) => {
    sizes.push(names.length);
    return new Map(names.map((name) => [name, "M0 0 L1 2"]));
  });
  const first = resolve("custom:0", "zap");
  const icons = await Promise.all(
    Array.from({ length: 66 }, (_, n) => resolve("custom:" + n, "zap")),
  );
  assert.deepEqual(sizes, [64, 2]);
  assert.equal(await first, icons[0]);
  const icon = icons[0];
  assert.ok("light" in icon);
  assert.match(String(icon.light), /^data:image\/svg\+xml;base64,/);
  assert.notEqual(icon.dark, icon.light);
});

test("keep native fallback icons when paths are unavailable, unsafe or rejected", async () => {
  const resolve = documentIcons(
    async () => new Map([["custom:porch", 'M1 1"/><script/>']]),
  );
  const offline = documentIcons(async () => {
    throw new Error("offline");
  });
  for (const get of [resolve, offline, documentIcons(undefined)]) {
    const icon = await get("custom:porch", "circle-slash");
    assert.ok("id" in icon);
    assert.equal(icon.id, "circle-slash");
  }
});

test("the Home Assistant sidebar uses the official symbol even offline", async () => {
  const resolve = documentIcons(undefined);
  for (const id of ["mdi:home-assistant", "hass:home-assistant"]) {
    const uri = String(await resolve(id, "home"));
    const svg = atob(uri.split(",")[1]);
    assert.match(svg, /viewBox="0 0 240 241"/);
    assert.match(svg, /fill="#18BCF2"/);
    assert.match(svg, /fill="#F2F4F9"/);
  }
});
