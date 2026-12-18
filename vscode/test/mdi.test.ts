import assert from "node:assert/strict";
import test from "node:test";
import { iconReferences, iconPaths, iconImage } from "../src/editor/mdi.ts";

test("only literal icon fields are previewed", () => {
  const text = `icon: 'mdi:lamp'
views:
  - icon: mdi:home # mdi:dog
    cards:
      - icon: "{{ 'mdi:alert' }}"
        name: mdi:dog
        content: |
          icon: mdi:alert
      - icon: custom:lamp`.replaceAll("\n", "\r\n");
  assert.deepEqual(
    iconReferences(text).map(({ start, end }) => text.slice(start, end)),
    ["'mdi:lamp'", "mdi:home"],
  );
  assert.equal(iconReferences("- icon: mdi:lamp\n".repeat(90)).length, 64);
});

test("data images only accept SVG path geometry", () => {
  assert.ok(
    iconImage("M1,1L2 2Z", true)?.startsWith("data:image/svg+xml;base64,"),
  );
  for (const path of [
    'M0 0"/><script/>',
    "url(https://example.com)",
    null,
    {},
    "M".repeat(33000),
  ])
    assert.equal(iconImage(path, false), undefined);
});

test("cache paths and missing names for a single connection", async () => {
  const calls: unknown[] = [];
  const load = iconPaths({
    async request<T>(type: string, fields?: Record<string, unknown>) {
      calls.push([type, fields]);
      return { lamp: "M0 0Z" } as T;
    },
  });
  assert.equal((await load(["lamp", "lamp", "missing"])).get("lamp"), "M0 0Z");
  await load(["missing", "lamp"]);
  assert.deepEqual(calls, [
    ["spook/editor/mdi_paths", { names: ["lamp", "missing"] }],
  ]);
});
