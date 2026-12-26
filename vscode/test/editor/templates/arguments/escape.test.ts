import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { argumentText } from "../../../../src/editor/templates/arguments/escape.ts";

test("escape the Jinja delimiter and literal backslashes before YAML quoting", () => {
  const value = String.raw`L'été "room" 👻 C:\lights\new` + "\\";
  for (const quote of ["'", '"']) {
    const expected =
      quote === "'"
        ? String.raw`L\'été "room" 👻 C:\\lights\\new\\`
        : String.raw`L'été \"room\" 👻 C:\\lights\\new\\`;
    for (const outer of [undefined, "'", '"']) {
      const delimiter =
        quote === outer ? (outer === "'" ? "''" : '\\"') : quote;
      const content = argumentText(value, quote, outer);
      const template = `Room {{ lookup(${delimiter}${content}${delimiter}) }}`;
      const yaml = `name: ${outer ?? ""}${template}${outer ?? ""}\n`;
      assert.equal(
        parse(yaml).name,
        `Room {{ lookup(${quote}${expected}${quote}) }}`,
      );
    }
  }
});

test("plain and block scalars preserve punctuation without introducing mappings or comments", () => {
  const value = "Room: 1 #2";
  const text = argumentText(value, "'", undefined);
  const template = `Room {{ lookup('${text}') }}`;
  for (const head of ["name: ", "name: |-\n  ", "name: >-\n  "])
    assert.equal(
      parse(head + template).name,
      String.raw`Room {{ lookup('Room\x3a 1 \x232') }}`,
    );
  assert.equal(argumentText(value, "'", '"'), value);
  assert.equal(
    argumentText("sensor.kitchen", '"', undefined),
    "sensor.kitchen",
  );
  assert.equal(argumentText("", '"', undefined), "");
});

test("skip malformed delimiters, controls, line separators and unpaired surrogates", () => {
  for (const char of [
    "\r",
    "\n",
    "\t",
    "\0",
    "\x7f",
    "\x85",
    "\u2028",
    "\u2029",
    "\u202e",
    "\ud800",
  ])
    assert.equal(argumentText("before" + char + "after", "'", '"'), undefined);
  assert.equal(argumentText("name", "", undefined), undefined);
  assert.equal(argumentText("name", "'", ">"), undefined);
});
