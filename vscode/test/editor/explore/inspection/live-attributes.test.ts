import assert from "node:assert/strict";
import test from "node:test";

import { liveAttributes } from "../../../../src/editor/explore/inspection/live-attributes.ts";

const id = "light.hall";

test("live attribute patches retain unchanged rows and invalidate removed keys", () => {
  const view = liveAttributes(id);
  const change = { c: { [id]: { "+": { a: { brightness: 112 } } } } };
  view.update(change);
  assert.deepEqual(view.rows(), []);
  view.update({
    a: {
      [id]: { s: "on", a: { mode: "night", brightness: 1 } },
      "light.other": { s: "off", a: { private: "ignored" } },
    },
  });
  const [brightness, mode] = view.rows();
  assert.equal(brightness.label, "brightness");
  assert.equal(mode.label, "mode");
  view.update(change);
  assert.deepEqual(view.rows(), [{ ...brightness, description: "112" }, mode]);
  view.update({ c: { [id]: { "-": { a: ["brightness"] } } } });
  assert.deepEqual(view.rows(), [mode]);
  view.update(change);
  assert.equal(view.template(brightness.key), undefined);
  assert.equal(
    view.template(mode.key),
    '{{ state_attr("light.hall", "mode") }}',
  );
  view.update({ r: [id] });
  view.update(change);
  assert.deepEqual(view.rows(), []);
  assert.equal(view.template(mode.key), undefined);
});

test("only inert previews leave the host and templates use the exact name", () => {
  const view = liveAttributes(id);
  const attributes = {
    access_token: "private",
    picture: "/api/image?token=private",
    url: "rtsp://user:private@example.test",
    config: { token: "private" },
    items: ["private"],
    '$(gear)"\nmode': "hello\nworld",
  };
  view.update({ a: { [id]: { s: "on", a: attributes } } });
  assert.doesNotMatch(JSON.stringify(view.rows()), /private|\$\(|\\n/);
  const row = view.rows().find((item) => item.description === "hello world")!;
  assert.equal(
    view.template(row.key),
    String.raw`{{ state_attr("light.hall", "$(gear)\"\nmode") }}`,
  );
  for (const value of [row.label, String(row.key), {}, null, 0, -1])
    assert.equal(view.template(value), undefined);
  view.update({ c: { [id]: { "+": { a: { items: "https://private" } } } } });
  assert.doesNotMatch(JSON.stringify(view.rows()), /private/);
});

test("fresh snapshots, invalid states and pause retire old template handles", () => {
  const view = liveAttributes(id);
  const snapshot = { a: { [id]: { s: "on", a: { brightness: 42 } } } };
  for (const event of [snapshot, { c: { [id]: { "+": { s: 7 } } } }, null]) {
    view.update(snapshot);
    const [{ key }] = view.rows();
    if (event) view.update(event);
    else view.clear();
    assert.equal(view.template(key), undefined);
    if (event !== snapshot) assert.deepEqual(view.rows(), []);
  }
});
