/**
 * X-ray's side panels, lists and popups title their parts like the rest of
 * the panel: a plain heading, no uppercase eyebrow. Only the drawing keeps
 * its capitals, like the labels of a map: the names of rooms and floors on
 * it, and the headings of its boxes. jsdom draws no CSS, so the sources are
 * read as written.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE = join(import.meta.dirname, "../src");

// Labels on the drawing itself.
const ON_THE_DRAWING = new Set([
  "components/xray/XrayFocus.vue",
  "components/xray/XrayImpactCanvas.vue",
  "assets/xray.css",
  "assets/xray-area.css",
  "assets/xray-focus.css",
]);

const xraySources = () => [
  ...readdirSync(join(SOURCE, "components/xray")).map(
    (name) => `components/xray/${name}`,
  ),
  ...readdirSync(join(SOURCE, "pages/xray"), { recursive: true })
    .map(String)
    .filter((name) => name.endsWith(".vue"))
    .map((name) => `pages/xray/${name}`),
  "assets/xray-search.css",
];

describe("X-ray's headings", () => {
  it("have no uppercase eyebrows off the drawing", () => {
    const shouting = xraySources()
      .filter((path) => !ON_THE_DRAWING.has(path))
      .filter((path) =>
        /\buppercase\b/u.test(readFileSync(join(SOURCE, path), "utf8")),
      );

    expect(shouting).toEqual([]);
  });

  it("keep the side panel's own heading plain", () => {
    const sheet = readFileSync(join(SOURCE, "assets/xray.css"), "utf8");
    const look = /\.xray-look-head\s*\{([^}]*)\}/u.exec(sheet)?.[1];

    expect(look).toBeDefined();
    expect(look).not.toContain("uppercase");
  });
});
