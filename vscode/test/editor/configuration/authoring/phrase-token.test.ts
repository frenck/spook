import assert from "node:assert/strict";
import test from "node:test";

import { phraseToken } from "../../../../src/editor/configuration/authoring/phrase-token.ts";

function token(raw: string) {
  return phraseToken(raw.replace("⌖", ""), raw.indexOf("⌖"));
}

test("replace the whole name but leave delimiters and the slot intact", () => {
  for (const [raw, kind, name] of [
    ["👻 turn on {⌖room:area_id}", "list", "room"],
    ["{room} and <light_⌖name>", "rule", "light_name"],
    ["{ro⌖om:@place}", "list", "room"],
    ["{café-２⌖}", "list", "café-２"],
    ["{{ template }} {⌖}", "list", ""],
    ["<⌖>", "rule", ""],
    [String.raw`\\{ro⌖om}`, "list", "room"],
  ]) {
    const start = raw.lastIndexOf(kind === "rule" ? "<" : "{") + 1;
    assert.deepEqual(
      token(raw),
      { kind, name, start, end: start + name.length, closed: true },
      raw,
    );
  }
});

test("offer suggestions for blank and partially typed references", () => {
  for (const [raw, kind, name] of [
    ["say {⌖", "list", ""],
    ["say <⌖", "rule", ""],
    ["say {ro⌖", "list", "ro"],
    ["say <li⌖ght", "rule", "light"],
  ]) {
    assert.deepEqual(
      token(raw),
      { kind, name, start: 5, end: 5 + name.length, closed: false },
      raw,
    );
  }
});

test("leave the capture marker outside the replacement", () => {
  assert.deepEqual(token("{@r⌖oom}"), {
    kind: "list",
    name: "room",
    start: 2,
    end: 6,
    closed: true,
  });
  assert.deepEqual(token("{@⌖"), {
    kind: "list",
    name: "",
    start: 2,
    end: 2,
    closed: false,
  });
});

test("skip escaped, nested, malformed or unrelated expressions", () => {
  for (const raw of [
    "⌖{room}",
    "{room}⌖",
    "Hello ⌖world",
    "{room:⌖area}",
    "{room:are⌖a}",
    "{⌖@room}",
    "{@r⌖oom:place}",
    "{room:@pl⌖ace}",
    "{ro⌖om:@}",
    "{1⌖..10:count}",
    "{1..10,2⌖:@count}",
    String.raw`\{ro⌖om}`,
    String.raw`\<ru⌖le>`,
    "{{ro⌖om}}",
    "{{ '<ru⌖le>' }}",
    "{{ {ro⌖om} }}",
    "{{ ro⌖",
    "{bad ⌖name}",
    "{ro⌖om>",
    "<ru⌖le}",
    "{ro⌖om:}",
    "{⌖:slot}",
    "<ru⌖le:slot>",
    "{ro⌖om:a:b}",
    "{ro⌖om:slot",
    "{room.<ru⌖le>}",
    "{outer{inner}<fa⌖ke>}",
    "{outer\\}<fa⌖ke>}",
  ])
    assert.equal(token(raw), undefined, raw);
});
