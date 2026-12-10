/**
 * The pictures of What uses it, Energy and Always on open readable: no text
 * under 12 pixels at rest, where the picture rests at scale 1. jsdom draws
 * no CSS, so the sizes are read from the stylesheets as written.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const sheet = (name: string) =>
  readFileSync(join(import.meta.dirname, "../src/assets", name), "utf8");

/** Every font size a sheet sets in pixels, with the rule it is in. */
const sizes = (css: string) =>
  [
    ...css
      .replace(/\/\*[\s\S]*?\*\//gu, "")
      .matchAll(/([^{}]+)\{[^{}]*?font-size:\s*([\d.]+)px/gu),
  ].map(([, selector, size]) => ({
    selector: selector!.trim(),
    size: Number(size),
  }));

describe("the sheets of the readable whole homes", () => {
  it.each(["xray-uses.css", "xray-energy.css"])(
    "sets no text under 12 pixels in %s",
    (name) => {
      const small = sizes(sheet(name)).filter(({ size }) => size < 12);

      expect(small).toEqual([]);
    },
  );
});
