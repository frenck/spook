import assert from "node:assert/strict";
import test from "node:test";

import {
  colorText,
  colorValues as valuesOf,
} from "../../../src/editor/yaml/color-values.ts";
import { fakeDocument } from "../../document.ts";

const colorValues = (text: string, area?: string) =>
  valuesOf(fakeDocument(text), area);

test("quoted hex keeps its quotes, case and shorthand when possible", () => {
  const text = `views:
  - cards:
      - color: '#ABC' # badge
        icon_color: "#abcdef"`;
  const [short, long] = colorValues(text);
  assert.deepEqual(short.rgb, [170, 187, 204]);
  assert.deepEqual(long.rgb, [171, 205, 239]);
  assert.equal(colorText(text, short, [0, 255, 170]), "'#0FA'");
  assert.equal(colorText(text, short, [1, 255, 170]), "'#01FFAA'");
  assert.equal(colorText(text, long, [0, 255, 170]), '"#00ffaa"');
});

test("only replace RGB numbers in flow and block lists", () => {
  for (const list of [
    "[255,0,  37]",
    "\r\n  - 255 # red 1\r\n  - 0\r\n  - 37",
  ]) {
    const text = "rgb_color: " + list + " # end";
    const [color] = colorValues(text);
    assert.deepEqual(color.rgb, [255, 0, 37]);
    const updated =
      text.slice(0, color.start) +
      colorText(text, color, [1, 222, 10]) +
      text.slice(color.end);
    assert.equal(
      updated,
      text.replace("255", "1").replace("0", "222").replace("37", "10"),
    );
  }
});

test("skip comments, templates, unrelated text and ambiguous or invalid channels", () => {
  assert.deepEqual(
    colorValues(`# color: '#fff'
color: #abc
state_color: '#abc'
alias: "#fff"
body: |
  color: '#fff'
icon_color: "{{ '#fff' }}"`),
    [],
  );
  for (const channels of [
    "1,2",
    "1,2,3,4",
    "1,2,'3'",
    "1,2,256",
    "1,2,-1",
    "1,2,010",
    "1,2,2.0",
    "1,2,'{{ x }}'",
  ]) {
    assert.deepEqual(colorValues(`rgb_color: [${channels}]`), []);
  }
});

test("package colors skip tagged references and anchors, retaining literal siblings", () => {
  const text = `automation:
  - triggers: !include motion.yaml
    actions:
      - action: light.turn_on
        data:
          rgb_color: [12, 34, 56]
          color: !secret '#abc'
          icon_color: !input "#fff"
          badge_color: &shared '#666'
          text_color: *shared
      - data: &defaults
          color: '#ccc'
      - data:
          rgb_color: [1, &green 2, 3]
      - data:
          rgb_color: [1, !secret 2, 3]
      - data:
          rgb_color: !input [1, 2, 3]
      - data:
          color: '#456'`;
  assert.deepEqual(
    colorValues(text).map(({ start, end }) => text.slice(start, end)),
    ["12, 34, 56", "'#456'"],
  );
});

test("theme hex edits preserve transparency, case and shorthand when representable", () => {
  for (const [hex, output] of [
    ["#ABC8", "#0FA8"],
    ["#AAbbCC88", "#00FFAA88"],
    ["#abc8", "#0fa8"],
    ["#aabbcc88", "#00ffaa88"],
  ]) {
    const text = "  primary-color: '" + hex + "'";
    const [value] = colorValues(text, "themes:named");
    assert.equal(value.alpha, 136 / 255);
    assert.equal(colorText(text, value, value.rgb), "'" + hex + "'");
    assert.equal(colorText(text, value, [0, 255, 170]), "'" + output + "'");
    assert.equal(colorText(text, value, [1, 2, 3], 0.5), "'#01020380'");
  }
});

test("adjust alpha only when the source includes it", () => {
  const text = "Night:\r\n  primary-color: rgba(1,  2, 3, .50) # note";
  const [value] = colorValues(text, "themes");
  assert.equal(colorText(text, value, [3, 2, 1]), "3,  2, 1, .50");
  assert.equal(colorText(text, value, [1, 2, 3], 0.125), "1,  2, 3, 0.125");
  assert.deepEqual(colorValues("color: '#abcd'"), []);
  assert.deepEqual(colorValues(text, "script"), []);
});
