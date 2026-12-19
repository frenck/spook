import assert from "node:assert/strict";
import test from "node:test";
import {
  attributes,
  attributeTemplate,
} from "../../../../src/editor/explore/inspection/attributes.ts";

const id = "light.hall";

test("inspecting a single entity keeps raw attribute names and short inert previews", () => {
  const values = {
    brightness: 128,
    access_token: "do not show",
    settings: { token: "do not show" },
    values: ["do not show", 2],
    "$(warning)\nmessage": "a".repeat(500),
    off: false,
  };
  const rows = attributes(
    [
      { entity_id: "other.entity", attributes: { brightness: 0 } },
      { entity_id: id, attributes: values },
    ],
    id,
  );
  assert.equal(rows.length, 6);
  assert.doesNotMatch(JSON.stringify(rows), /do not show/);
  const items = new Map(rows.map((row) => [row.name, row]));
  assert.equal(items.get("brightness")?.description, "128");
  assert.equal(items.get("off")?.description, "false");
  assert.equal(items.get("values")?.description, "2 items");
  const unusual = items.get("$(warning)\nmessage")!;
  assert.doesNotMatch(unusual.label, /\$\(|\n/);
  assert.equal(unusual.description.length, 120);
});

test("missing and malformed entity data have no attributes", () => {
  for (const raw of [null, {}, [null, {}], [{ entity_id: id, attributes: [] }]])
    assert.deepEqual(attributes(raw, id), []);
});

test("state_attr templates quote special characters and preserve raw names", () => {
  assert.equal(
    attributeTemplate(id, 'say "hi"\\test\n'),
    String.raw`{{ state_attr("light.hall", "say \"hi\"\\test\n") }}`,
  );
});

test("do not preview credentials embedded in camera paths and stream URLs", () => {
  const values = {
    entity_picture: "/api/camera_proxy/camera.gate?token=private",
    stream: "rtsp://user:private@example.test:554/live",
    path: "https://example.test/private",
  };
  const rows = attributes([{ entity_id: id, attributes: values }], id);
  assert.deepEqual(
    rows.map((row) => row.description),
    ["Hidden", "Hidden", "Hidden"],
  );
});
