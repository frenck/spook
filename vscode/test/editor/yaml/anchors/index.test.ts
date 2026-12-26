import assert from "node:assert/strict";
import test from "node:test";

import {
  documentAnchors,
  renameAnchor,
} from "../../../../src/editor/yaml/anchors/index.ts";
import { fakeDocument } from "../../../document.ts";

const analysis = (text: string) => documentAnchors(fakeDocument(text));
const anchors = (text: string) => analysis(text).anchors;
const anchorProblems = (text: string) => analysis(text).problems;

test("return UTF-16 name ranges for nested collections, flow merges and aliases", () => {
  const text = [
    "# 👻 &fake *fake",
    "base: &room",
    "  light: &list [light.hall, light.kitchen]",
    "copy: {<<: *room, lights: *list}",
    "again: [*room, *list]",
  ].join("\r\n");
  const entries = anchors(text);
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ["room", "list"],
  );
  assert.equal(entries[0].mapping, true);
  assert.equal(entries[1].mapping, false);
  for (const { name, start, end, uses } of entries) {
    assert.equal(start, text.indexOf("&" + name) + 1);
    assert.equal(text.slice(start, end), name);
    assert.deepEqual(
      uses.map((use) => text.slice(use.start - 1, use.end)),
      ["*" + name, "*" + name],
    );
    assert.deepEqual(
      uses.map((use) => use.start),
      [text.indexOf("*" + name) + 1, text.lastIndexOf("*" + name) + 1],
    );
  }
});

test("ignore comments, quoted text and block content, retaining tagged and quoted nodes", () => {
  const text = [
    'title: "👻 &fake *tag"',
    "value: &tag !secret token_name # *tag",
    "list: [!include &file 'other.yaml', *file, *tag]",
    "quote: &quote '&ignored *tag'",
    "description: &body |-",
    "  &not_real *body",
    "a: *quote",
    "b: *body",
  ].join("\n");
  const entries = anchors(text);
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ["tag", "file", "quote", "body"],
  );
  for (const entry of entries) {
    assert.equal(entry.uses.length, 1);
    assert.equal(text.slice(entry.start, entry.end), entry.name);
    assert.equal(
      text.slice(entry.uses[0].start, entry.uses[0].end),
      entry.name,
    );
  }
  assert.equal(entries[0].uses[0].start, text.indexOf("*tag]") + 1);
});

test("handle anchors on the document, sequence items, explicit keys and empty values", () => {
  const text =
    "&doc\n? &key name\n: &empty\nlist:\n  - &nested\n    key: *key\n  - *nested\n  - *empty";
  const entries = anchors(text);
  assert.deepEqual(
    entries.map((e) => [e.name, e.uses.length]),
    [
      ["doc", 0],
      ["key", 1],
      ["empty", 1],
      ["nested", 1],
    ],
  );
  assert.equal(entries[0].start, 1);
});

test("skip malformed documents and names without hiding independent valid anchors", () => {
  for (const text of [
    "a: &foo [\nb: *foo",
    "a: &foo ok\n---\nx: *foo",
    "a: *missing",
    "a: &foo &bar value\nb: *foo",
    "a: &loop [*loop]",
    "a: *later\nb: &later ok\nc: *later",
  ])
    assert.deepEqual(anchors(text), [], text);
  const text =
    "a: &bad.name ok\nb: &dup 1\nc: &dup 2\nd: *dup\ne: &good yes\nf: *good";
  assert.deepEqual(
    anchors(text).map((e) => e.name),
    ["good"],
  );
  assert.deepEqual(
    anchorProblems(text).map((p) => [p.code, text.slice(p.start, p.end)]),
    [
      ["anchor.invalid", "bad.name"],
      ["anchor.duplicate", "dup"],
    ],
  );
  assert.equal(anchorProblems(text)[1].start, text.lastIndexOf("&dup") + 1);
});

test("rename only a definition and its bound uses, including aliases in keys", () => {
  const text =
    "a: &old one\n? *old\n: '*old'\nb: [*old, &other two, *other] # &old";
  const [entry] = anchors(text);
  const edits = renameAnchor(text, entry, "new_2-x");
  assert.ok(edits);
  assert.equal(edits.length, 3);
  const result = edits.reduceRight(
    (s, edit) => s.slice(0, edit.start) + "new_2-x" + s.slice(edit.end),
    text,
  );
  assert.equal(
    result,
    "a: &new_2-x one\n? *new_2-x\n: '*old'\nb: [*new_2-x, &other two, *other] # &old",
  );
  assert.deepEqual(
    anchors(result).map((e) => e.uses.length),
    [2, 1],
  );
});

test("refuse invalid names, stale edits, collisions and capture of unresolved aliases", () => {
  const text =
    "a: &old one\nb: *old\nc: *free\nd: &taken other\ne: &ambiguous 1\nf: &ambiguous 2";
  const [entry] = anchors(text);
  for (const name of [
    "old",
    "",
    "a b",
    "*new",
    "name.",
    "é",
    "x\ny",
    "free",
    "taken",
    "ambiguous",
  ])
    assert.equal(renameAnchor(text, entry, name), undefined, name);
  for (const changed of [
    "# new\n" + text,
    text + "\nnew: *old",
    text.replace("*old", "*new"),
    text.replace("*old", " *old"),
  ])
    assert.equal(renameAnchor(changed, entry, "next"), undefined);
  assert.equal(renameAnchor(text, { ...entry, uses: [] }, "new"), undefined);
});

test("a longer name cannot break an implicit YAML key", () => {
  const text = "&key first: hello\nother: *key";
  const [entry] = anchors(text);
  assert.equal(renameAnchor(text, entry, "z".repeat(1024)), undefined);
});
