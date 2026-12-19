import assert from "node:assert/strict";
import test from "node:test";
import {
  includeAt,
  includes,
} from "../../../src/editor/configuration/includes.ts";

test("read Home Assistant file and directory tags at any nesting depth", () => {
  const text = `automation: !include automations.yaml # comment
homeassistant:
  packages: !include_dir_named packages
script: !include_dir_merge_named scripts/
scene: !include_dir_merge_list "scene files"
sensor:
  - !include_dir_list 'one''s sensors'
`;
  assert.deepEqual(
    includes(text).map(({ tag, directory, path, start, end }) => [
      tag,
      directory,
      path,
      text.slice(start, end),
    ]),
    [
      ["!include", false, "automations.yaml", "automations.yaml"],
      ["!include_dir_named", true, "packages", "packages"],
      ["!include_dir_merge_named", true, "scripts/", "scripts/"],
      ["!include_dir_merge_list", true, "scene files", '"scene files"'],
      ["!include_dir_list", true, "one's sensors", "'one''s sensors'"],
    ],
  );
});

test("ignore tag lookalikes, other tags, templates, keys and block values", () => {
  assert.deepEqual(
    includes(`# !include example.yaml
message: "!include in a string"
template: >-
  !include message.yaml
password: !secret token
value: !input device
other: !include_dir_merge something
dynamic: !include "{{ path }}"
empty: !include
block: !include |
  something
!include key: value
`),
    [],
  );
});

test("place completion edits at a missing value without replacing comments", () => {
  const text = "automation: !include   # file\r\nscript: !include scripts.yaml";
  const cursor = text.indexOf("   ") + 1;
  assert.deepEqual(includeAt(text, cursor), {
    tag: "!include",
    directory: false,
    path: "",
    start: cursor,
    end: cursor,
  });
  assert.equal(includeAt(text, text.indexOf("file")), undefined);
  assert.equal(includeAt(text, text.indexOf("!include")), undefined);
  assert.equal(includeAt(text, text.length)?.path, "scripts.yaml");
  assert.deepEqual(
    includes(text).map((item) => item.path),
    ["scripts.yaml"],
  );
});

test("an unfinished quote cannot select later lines or become a link", () => {
  for (const quote of ["'", '"']) {
    const prefix = "script: !include " + quote + "folder/";
    const text = prefix + "\nother: value\n";
    assert.deepEqual(includes(text), []);
    assert.deepEqual(includeAt(text, prefix.length), {
      tag: "!include",
      directory: false,
      path: "folder/",
      start: prefix.indexOf(quote),
      end: prefix.length,
    });
    assert.equal(includeAt(text, text.indexOf("value")), undefined);
  }
});

test("complete the whole quoted value and leave a broken sibling alone", () => {
  const text = 'script: !include "test dir/one.yaml" # included\nother: [';
  const hit = includeAt(text, text.indexOf("dir"));
  assert.ok(hit);
  assert.equal(text.slice(hit.start, hit.end), '"test dir/one.yaml"');
  assert.equal(hit.path, "test dir/one.yaml");
});
