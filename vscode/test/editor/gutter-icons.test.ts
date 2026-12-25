import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The themes VS Code starts with, and some common ones that sit closer to the
// middle.
const light = {
  "Light Modern": "#f8f8f8",
  "Quiet Light": "#f5f5f5",
  "Solarized Light": "#fdf6e3",
};
const dark = {
  "Dark Modern": "#1f1f1f",
  Monokai: "#272822",
  "Solarized Dark": "#002b36",
};

const icons = {
  pass: { ...light, ...dark },
  "not-passed": { ...light, ...dark },
  "pass-earlier": { ...light, ...dark },
  "not-passed-earlier": { ...light, ...dark },
  fail: { ...light, ...dark },
  "trace-step": dark,
  "trace-step-light": light,
  "trace-stop": dark,
  "trace-stop-light": light,
  "trace-trigger": dark,
  "trace-trigger-light": light,
};

// How WCAG works out the contrast between two colors.
const luminance = (color: string) => {
  const [red, green, blue] = [1, 3, 5].map((start) => {
    const part = parseInt(color.slice(start, start + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });

  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

const contrast = (one: string, other: string) => {
  const [dark, light] = [luminance(one), luminance(other)].sort(
    (a, b) => a - b,
  );

  return (light + 0.05) / (dark + 0.05);
};

test("the icons beside the lines stand out in light and dark themes", () => {
  for (const [icon, backgrounds] of Object.entries(icons)) {
    const svg = readFileSync(
      new URL(`../../media/${icon}.svg`, import.meta.url),
      "utf8",
    );
    // The first color is the one against the background. What follows is drawn
    // on top of it.
    const color = /#[0-9a-f]{6}/i.exec(svg)?.[0];
    assert.ok(color, `${icon} has a color`);

    for (const [theme, background] of Object.entries(backgrounds)) {
      const found = contrast(color, background);
      assert.ok(found >= 3, `${icon} in ${theme}: ${found.toFixed(2)}`);
    }
  }
});
