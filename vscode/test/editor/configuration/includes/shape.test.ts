import assert from "node:assert/strict";
import test from "node:test";

import { shape } from "../../../../src/editor/configuration/includes/shape.ts";

test("return direct mapping keys with file offsets and no value or nested key data", () => {
  const text = [
    "# 👻 Home",
    "---",
    "'First room':",
    "  private_name: private_value",
    "»room: !secret private_secret",
    "last: !include private_path.yaml",
    'template: "{{ private_expression }}"',
    "",
  ].join("\r\n");
  const result = shape(text);
  assert.equal(result.kind, "mapping");
  assert.equal(result.count, 4);
  assert.equal(text.slice(result.start, result.end), "'First room'");
  assert.deepEqual(
    result.keys?.map(({ name, start, end }) => [name, text.slice(start, end)]),
    [
      ["First room", "'First room'"],
      ["»room", "»room"],
      ["last", "last"],
      ["template", "template"],
    ],
  );
  assert.doesNotMatch(JSON.stringify(result), /private/);
});

test("count direct list items and locate the first list indicator", () => {
  for (const [source, indicator] of [
    ["- !include private.yaml\n- nested: [a, b]", "-"],
    ["[private, {token: private}]", "["],
  ]) {
    const prefix = "# Header\n---\n";
    const text = prefix + source;
    const result = shape(text);
    assert.deepEqual(result, {
      kind: "list",
      start: prefix.length,
      end: prefix.length + 1,
      count: 2,
    });
    assert.equal(text.slice(result.start, result.end), indicator);
  }
});

test("follow annotatedyaml null semantics and keep zero-length collections distinct", () => {
  for (const text of ["", "# Empty\n", "---\n", "null", "~"])
    assert.equal(shape(text).kind, "empty", text);
  assert.deepEqual(shape("{}"), {
    kind: "mapping",
    start: 0,
    end: 1,
    keys: [],
    count: 0,
  });
  assert.deepEqual(shape("[]"), { kind: "list", start: 0, end: 1, count: 0 });
  for (const text of [
    "false",
    "0",
    "''",
    "'null'",
    "private",
    "|\n  private",
  ]) {
    const result = shape(text);
    assert.equal(result.kind, "scalar", text);
    assert.ok(result.end > result.start);
    assert.doesNotMatch(JSON.stringify(result), /private/);
  }
});

test("only a direct literal include can forward ownership", () => {
  const text = "# Source\n!include 'private file.yaml' # note";
  const result = shape(text);
  assert.equal(result.kind, "include");
  assert.equal(text.slice(result.start, result.end), "'private file.yaml'");
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.equal(shape("key: !include file.yaml").kind, "mapping");
  assert.equal(shape("'!include file.yaml'").kind, "scalar");
});

test("identify simple strings using Home Assistant key types", () => {
  const text = '{x: 1, y: 2, n: true, "on": false, "03": a}';
  assert.deepEqual(
    shape(text).keys?.map(({ name }) => name),
    ["x", "y", "n", "on", "03"],
  );
  for (const key of ["on", "yes", "false", "null", "1", "2026-03-20"])
    assert.equal(shape(key + ": private").kind, "unknown", key);
});

test("ambiguous roots, keys, aliases, merges and invalid YAML expose no partial metadata", () => {
  for (const text of [
    "yes: private\ntrue: private",
    "!include",
    "!include ''",
    "!include [private]",
    "!include '{{ private }}'",
    "!include_dir_merge_named private",
    "!secret private",
    "!env_var private",
    "!input private",
    "!!map {a: private}",
    "a: !unknown private",
    "a: &source private\nb: *source",
    "a: *private",
    "<<: {private: a}",
    "a: {<<: {private: a}}",
    "a:\n  '{{ private }}': 1",
    "%YAML 1.2\n---\non: private",
    "? [private, key]\n: value",
    "!secret private: value",
    "'{{ private }}': value",
    "'[[[ private ]]]': value",
    '"private\\nkey": value',
  ]) {
    assert.deepEqual(shape(text), { kind: "unknown", start: 0, end: 0 }, text);
  }
});

test("cache bounded syntax spans without source values or parser details", () => {
  const prefix = "# 🌙\r\nprivate_key: first\r\n";
  const text = prefix + "private_key: private_value\r\n".repeat(12);
  const result = shape(text);
  assert.equal(result.kind, "unknown");
  assert.equal(result.syntax?.length, 10);
  assert.equal(result.syntax[0].start, prefix.length);
  for (const [index, { start, end, message }] of result.syntax.entries()) {
    assert.equal(
      start,
      prefix.length + index * "private_key: private_value\r\n".length,
    );
    assert.equal(end, start + 1);
    assert.match(message, /more than once/);
  }
  assert.doesNotMatch(JSON.stringify(result), /private|first/);
});

test("clamp incomplete syntax at EOF and keep diagnostics local to the malformed text", () => {
  for (const text of [
    "private: [",
    'private: "unfinished',
    "a: 1\n---\nb: private",
    "private: 1\n  nested: value",
  ]) {
    const result = shape(text);
    assert.equal(result.kind, "unknown");
    assert.ok(result.syntax?.length);
    for (const { start, end, message } of result.syntax) {
      assert.ok(0 <= start && start < end && end <= text.length);
      assert.ok(message.length);
    }
    assert.doesNotMatch(JSON.stringify(result), /private|unfinished|nested/);
  }
});
