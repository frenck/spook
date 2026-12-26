import assert from "node:assert/strict";
import { test } from "node:test";

import manifest from "../../package.json" with { type: "json" };
import { palette } from "../../themes/catalog.mjs";
import { colorTheme } from "../../themes/theme.mjs";

function luminance(hex) {
  const values = hex
    .slice(1)
    .match(/../g)
    .map((pair) => Number.parseInt(pair, 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2] + 0.05;
}
const entries = manifest.contributes.themes;
test("Home Assistant light themes appear in the light and high contrast groups", () => {
  const light = entries.filter(
    ({ label }) =>
      label.startsWith("Home Assistant ") && label.endsWith(" Light"),
  );
  assert.deepEqual(Object.fromEntries(light.map((t) => [t.label, t.uiTheme])), {
    "Home Assistant Light": "vs",
    "Home Assistant Colour Blind Blue-Yellow Light": "vs",
    "Home Assistant Colour Blind Red-Green Light": "vs",
    "Home Assistant High Contrast Light": "hc-light",
  });
});

test("Spook and Home Assistant offer distinct variants and no duplicate light modes", () => {
  assert.equal(entries.length, 20);
  for (const key of ["label", "path"])
    assert.equal(new Set(entries.map((t) => t[key])).size, 20);
  for (const entry of entries)
    assert.doesNotMatch(entry.label, /(Midnight|Dimmed) Light/);
});
for (const { label, path, uiTheme } of entries)
  test(label, async () => {
    const [, id, mode] =
      /^\.\/dist\/themes\/((?:spook|home_assistant)[a-z_]*)-(dark|light)\.json$/.exec(
        path,
      );
    const high = label.includes("High Contrast");
    assert.equal(
      uiTheme,
      (high
        ? { dark: "hc-black", light: "hc-light" }
        : { dark: "vs-dark", light: "vs" })[mode],
    );
    const theme = colorTheme(label, mode, await palette(id, mode), high);
    const { colors } = theme;
    for (const color of Object.values(colors))
      assert.match(color, /^#[a-f0-9]{6}(?:[a-f0-9]{2})?$/i);
    const bg = luminance(colors["editor.background"]);
    for (const color of [
      ...Object.values(theme.semanticTokenColors).map((token) =>
        typeof token === "string" ? token : token.foreground,
      ),
      ...theme.tokenColors.map((token) => token.settings.foreground),
      ...["editor", "editorError", "editorWarning", "editorInfo"].map(
        (key) => colors[key + ".foreground"],
      ),
    ]) {
      const ratio = luminance(color) / bg;
      assert.ok(Math.max(ratio, 1 / ratio) >= (high ? 7 : 4.5), color);
    }
  });
