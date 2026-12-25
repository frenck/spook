import assert from "node:assert/strict";
import test from "node:test";

import {
  renameLinks,
  renameView,
  viewNameAt,
} from "../../../../src/editor/dashboards/editing/rename.ts";
import type { Edit } from "../../../../src/editor/yaml/spans.ts";

function apply(text: string, changes: Edit[]) {
  for (const change of [...changes].reverse()) {
    text = text.slice(0, change.start) + change.text + text.slice(change.end);
  }
  return text;
}

const dashboard = `views:
  - title: 🌙
    subview: true
    back_path: '/main/old/?tab=1#popup'
  - path: "old" # old
    title: old
    cards:
      - type: button
        tap_action:
          action: navigate
          navigation_path: /main/old#panel
        hold_action:
          action: perform-action
          data: {navigation_path: /main/old}
      - type: area
        navigation_path: "/main/old/"
      - type: area
        navigation_path: /main/old-room
      - type: area
        navigation_path: /other/old
`.replaceAll("\n", "\r\n");

const at = dashboard.indexOf('"old"') + 1;

test("rename only explicit view path declarations and their literal navigation links", () => {
  assert.deepEqual(viewNameAt(dashboard, "main", at), {
    name: "old",
    start: at,
    end: at + 3,
  });
  for (const token of ["🌙", "title: old", "/main/old", "path:", "old-room"])
    assert.equal(
      viewNameAt(dashboard, "main", dashboard.indexOf(token)),
      undefined,
    );
  const changes = renameView(dashboard, "main", at, "café");
  assert.equal(changes.length, 4);
  assert.equal(
    apply(dashboard, changes),
    dashboard
      .replace('"old"', '"café"')
      .replaceAll("/main/old/", "/main/café/")
      .replace("/main/old#", "/main/café#"),
  );
  assert.deepEqual(renameView(dashboard, "main", at, "old"), []);
});

test("cross-dashboard edits preserve the original scalar quoting, slash and suffix", () => {
  const text = `views: [{path: old, subview: true, back_path: '/main/old#frag', cards: [{type: area, navigation_path: "/main/old/?q=old#frag"}]}]`;
  assert.equal(
    apply(text, renameLinks(text, "/main/old", "/main/new")),
    text.replaceAll("/main/old", "/main/new"),
  );
  assert.deepEqual(renameLinks(text, "/no/match", "/no/other"), []);
  assert.deepEqual(renameLinks(text, "/main/old", "/main/old"), []);
});

test("safe YAML string replacements preserve existing quotes", () => {
  for (const [before, after] of [
    ["old", '"true"'],
    ["'old'", "'true'"],
    ['"old"', '"true"'],
  ]) {
    const text = "views: [{path: " + before + "}]";
    assert.equal(
      apply(text, renameView(text, "main", text.indexOf("old"), "true")),
      "views: [{path: " + after + "}]",
    );
  }
});

test("reject path collisions, unsafe names, indirect declarations and malformed dashboards", () => {
  const text = "views: [{path: old}, {path: taken}, {title: Room}]";
  for (const name of [
    "taken",
    "2",
    "01",
    "../other",
    "a/b",
    "a?x",
    "{{ x }}",
    "hass-unused-entities",
    "",
    "x\n",
  ]) {
    assert.throws(
      () => renameView(text, "main", text.indexOf("old"), name),
      Error,
      name,
    );
  }
  for (const view of [
    "path: old, strategy: {}",
    "path: old, type: custom:other",
    "path: &alias old",
    "path: '{{ old }}'",
    "title: old",
    "path: old, path: old",
    "path: old}, {path: old",
    "path: old, cards: [",
  ]) {
    const source = "views: [{" + view + "}]";
    assert.equal(
      viewNameAt(source, "main", source.indexOf("old")),
      undefined,
      view,
    );
    assert.throws(() =>
      renameView(source, "main", source.indexOf("old"), "new"),
    );
  }
});

test("reject edits through YAML aliases, escaped paths and templated suffixes", () => {
  for (const path of [
    "&alias /main/old",
    String.raw`"/main/\u006fld"`,
    "'/main/old?q={{ value }}'",
  ]) {
    const source = "views: [{subview: true, back_path: " + path + "}]";
    assert.throws(() => renameLinks(source, "/main/old", "/main/new"));
  }
});

test("leave a dashboard alone when a merge can hold one of its links", () => {
  const text = `views:
  - path: old
    cards:
      - type: button
        <<: {tap_action: {action: navigate, navigation_path: /main/old}}
`;
  assert.equal(viewNameAt(text, "main", text.indexOf("old")), undefined);
  assert.throws(() => renameView(text, "main", text.indexOf("old"), "new"));
  assert.throws(() => renameLinks(text, "/main/old", "/main/new"));
});

test("rename an encoded link while keeping the declaration literal and the URL suffix intact", () => {
  const links = `views:
  - subview: true
    back_path: '/rooms/caf%C3%A9/?a=1#test'
    cards:
      - type: area
        navigation_path: "/rooms/caf%C3%A9#panel"
`;
  const updated = links.replaceAll("caf%C3%A9", "%C3%A9t%C3%A9");
  assert.equal(
    apply(links, renameLinks(links, "/rooms/café", "/rooms/été")),
    updated,
  );
  const text = links + "  - path: café\n";
  assert.equal(
    apply(text, renameView(text, "rooms", text.indexOf("café"), "été")),
    updated + "  - path: été\n",
  );
});
