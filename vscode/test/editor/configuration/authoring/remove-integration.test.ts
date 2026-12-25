import assert from "node:assert/strict";
import test from "node:test";

import { removal } from "../../../../src/editor/configuration/authoring/remove-integration.ts";

function remove(source: string, key = "obsolete") {
  const start = source.indexOf(key);
  const edit = removal(source, start, start + key.length);
  if (edit)
    return source.slice(0, edit.start) + edit.text + source.slice(edit.end);
}

test("remove only the selected labeled section and preserve sibling comments", () => {
  const before = "# 👻\r\nrecorder: {} # keep\r\n";
  const obsolete =
    "'obsolete upstairs':\r\n  token: !secret old\r\n  list: [one, two] # remove\r\n";
  const after = "  # retained\r\n# Next\r\nscript: !include scripts.yaml\r\n";
  assert.equal(
    remove(before + obsolete + after, "'obsolete upstairs'"),
    before + after,
  );
});

test("leave a mapping for the last key of a package or root", () => {
  const parent = "homeassistant:\r\n  packages:\r\n    porch:\r\n";
  const after = "    other: {}\r\n";
  assert.equal(
    remove(parent + "      obsolete: # remove\r\n" + after),
    parent + "      {}\r\n" + after,
  );
  assert.equal(remove("obsolete: !include obsolete.yaml"), "{}");
  assert.equal(remove("obsolete:\n# keep\n"), "{}\n# keep\n");
});

test("handle scalar, empty and block values with or without a terminal newline", () => {
  for (const suffix of [
    "",
    " # old\n",
    " false",
    " |\n  old\n  sensor: example\n",
    "\n  - item\n",
  ]) {
    assert.equal(remove("script: {}\nobsolete:" + suffix), "script: {}\n");
  }
});

test("require exact offsets and refuse ambiguous keys, layouts or references", () => {
  for (const text of [
    "'obsolete': true",
    "obsolete_key: {}",
    "other: obsolete",
    "obsolete: true\nobsolete: false",
    "obsolete: [bad",
    "{obsolete: true, script: {}}",
    "package: !custom\n  obsolete: true",
    "list:\n  - obsolete: true",
    "!custom obsolete: true",
    "obsolete: &shared {a: b}\nscript: *shared",
    "obsolete: *missing",
    "obsolete:\n  old: &nested true",
    "<<: {other: true}\nobsolete: {}",
  ])
    assert.equal(remove(text), undefined, text);
});

test("remove a whole platform row by its quoted key, preserving adjacent comments", () => {
  const before = "sensor:\r\n  - platform: modern\r\n  # keep\r\n";
  const old =
    "  - name: porch\r\n    'platform': legacy\r\n    token: !secret old\r\n    extra: # inline\r\n";
  const after = "  # next\r\n  - platform: current\r\nscript: {}\r\n";
  assert.equal(remove(before + old + after, "'platform'"), before + after);
});

test("preserve empty platform lists in includes, root and package files", () => {
  assert.equal(remove("- platform: old", "platform"), "[]");
  assert.equal(
    remove("-\r\n  platform: old\r\n- platform: new", "platform"),
    "- platform: new",
  );
  assert.equal(
    remove("sensor:\n- platform: old\n# keep\n", "platform"),
    "sensor:\n  []\n# keep\n",
  );
  for (const lines of [
    ["sensor"],
    ["porch", "sensor"],
    ["packages", "porch", "sensor"],
    ["homeassistant", "packages", "porch", "sensor upstairs"],
  ]) {
    const prefix = lines
      .map((name, index) => "  ".repeat(index) + name + ":\n")
      .join("");
    const indent = "  ".repeat(lines.length);
    assert.equal(
      remove(
        prefix +
          indent +
          "- platform: legacy\n" +
          indent +
          "  nested: {name: old}\n",
        "platform",
      ),
      prefix + indent + "[]\n",
    );
  }
});

test("refuse single mappings, nested payloads, indirect and flow platforms", () => {
  for (const text of [
    "platform: old\nname: retained",
    "sensor: [{platform: old}]",
    "sensor:\n  - {platform: old}",
    "sensor:\n  - platform: !secret name",
    "sensor:\n  - platform: '{{ component }}'",
    "sensor:\n  - platform: old\n    secret: &alias key",
    "sensor:\n  - config:\n      platform: old",
    "sensor:\n  - list:\n      - platform: old",
    "homeassistant:\n  other:\n    sensor:\n      - platform: old",
  ])
    assert.equal(remove(text, "platform"), undefined, text);
});
