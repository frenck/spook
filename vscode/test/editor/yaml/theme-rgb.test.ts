import assert from "node:assert/strict";
import test from "node:test";

import { colorText } from "../../../src/editor/yaml/color-values.ts";
import { themeRgb } from "../../../src/editor/yaml/theme-rgb.ts";

test("edit only theme RGB channels, keeping quotes, spacing, comments and alpha", () => {
  const prefix = "# 🌙\r\n  primary-color: ";
  for (const quote of ["", "'", '"']) {
    const source = quote + "rgba( 0,  255 ,\t0, .50 )" + quote;
    const text = prefix + source + " # theme";
    const color = themeRgb(text, prefix.length, prefix.length + source.length)!;
    assert.deepEqual(color.rgb, [0, 255, 0]);
    assert.equal(color.alpha, 0.5);
    const alpha = text.indexOf(".50");
    assert.deepEqual(color.alphaChannel, { start: alpha, end: alpha + 3 });
    assert.deepEqual(
      color.channels?.map(({ start, end }) => text.slice(start, end)),
      ["0", "255", "0"],
    );
    assert.equal(text.slice(color.start, color.end), "0,  255 ,\t0");
    const updated =
      text.slice(0, color.start) +
      colorText(text, color, [128, 3, 44]) +
      text.slice(color.end);
    assert.equal(
      updated,
      prefix + quote + "rgba( 128,  3 ,\t44, .50 )" + quote + " # theme",
    );
  }
});

test("plain RGB omits alpha and RGBA accepts both endpoints", () => {
  const rgb = "RGB(12,12,12)";
  assert.deepEqual(themeRgb(rgb, 0, rgb.length), {
    start: 4,
    end: 12,
    rgb: [12, 12, 12],
    channels: [
      { start: 4, end: 6 },
      { start: 7, end: 9 },
      { start: 10, end: 12 },
    ],
  });
  for (const value of ["0", "0.25", ".75", "1.0", "1"]) {
    const text = "rgba(1,2,3," + value + ")";
    assert.equal(themeRgb(text, 0, text.length)?.alpha, Number(value));
  }
});

test("skip nonliteral values and ambiguous or out-of-range channels", () => {
  for (const text of [
    "rgb(0,0)",
    "rgba(0,0,0)",
    "rgb(0,0,0,1)",
    "rgb(0 0 0)",
    "rgb(-1,0,0)",
    "rgb(0,256,1)",
    "rgb(0,0,2.0)",
    "rgb(010,2,3)",
    "rgb(1%,2%,3%)",
    "rgb(1,\n2,3)",
    "rgb(0,0,0)\n",
    "rgba(0,0,0,1.00000000000000001)",
    "rgba(0,0,0,2)",
    "rgba(0,0,0,-0.5)",
    "rgba(0,0,0,50%)",
    "rgba(0,0,0,var(--opacity))",
    "rgb({{ red }},0,0)",
    "var(--fallback, rgb(0,0,0))",
    "!secret rgb(0,0,0)",
    "'rgb(0,0,0)\"",
    "rgb(0,0,0) # comment",
  ])
    assert.equal(themeRgb(text, 0, text.length), undefined, text);
  const text = "rgb(0,0,0)";
  assert.equal(themeRgb(text, 0, text.length + 1), undefined);
  assert.equal(themeRgb(text, 0.5, text.length), undefined);
});
