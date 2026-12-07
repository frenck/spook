/**
 * What steps back through the Problems lens, read from the stylesheets: a
 * fine room or a faded device steps back at rest only. Pointed at, or
 * focused, it is itself again, focus glow and all. jsdom draws no CSS, so
 * the rules are read as written.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const sheet = (name: string) =>
  readFileSync(join(import.meta.dirname, "../src/assets", name), "utf8");

/** Every rule of a sheet: each of its selectors, with its declarations. */
const rules = (css: string) =>
  [
    ...css.replace(/\/\*[\s\S]*?\*\//gu, "").matchAll(/([^{}]+)\{([^{}]*)\}/gu),
  ].flatMap(([, selectors, body]) =>
    // A comma inside `:not()` or `:is()` belongs to that selector.
    selectors!.split(/,(?![^()]*\))/u).map((selector) => ({
      selector: selector.trim(),
      body: body!,
    })),
  );

const AT_REST = ":not(:hover, :focus-visible)";

/** The rules that make something step back: muted ink, no glow, a fade. */
const stepsBack = (body: string) =>
  /--xray-(highlighted|text|dimmed):\s*var\(--xray-muted\)|box-shadow:\s*none|opacity:\s*0?\.\d/u.test(
    body,
  );

describe("what steps back, steps back at rest only", () => {
  it("leaves a fine room its own hover and focus, glow and all", () => {
    const fading = rules(sheet("xray.css")).filter(
      ({ selector, body }) =>
        /\.xray-(tile|corner)\[data-fine\]/u.test(selector) && stepsBack(body),
    );

    expect(fading.length).toBeGreaterThan(0);
    for (const { selector } of fading) {
      expect(selector).toContain(AT_REST);
    }
  });

  it("gives a faded device its name and icon back when pointed at", () => {
    const fading = rules(sheet("xray-area.css")).filter(
      ({ selector, body }) =>
        selector.includes(".xray-node[data-faded]") && stepsBack(body),
    );

    expect(fading.length).toBeGreaterThan(0);
    for (const { selector } of fading) {
      expect(selector).toContain(AT_REST);
    }
  });

  it("never fades the box of a device by opacity: its twin would come over it", () => {
    // The faded box itself, whatever pseudo-classes the node carries: not
    // its children, not its twin.
    const boxes = rules(sheet("xray-area.css")).filter(
      ({ selector }) =>
        selector.includes(".xray-node[data-faded]") &&
        selector.endsWith(" .xray-node-box"),
    );

    expect(boxes.length).toBeGreaterThan(0);
    for (const { selector, body } of boxes) {
      expect(body, selector).not.toMatch(/opacity:/u);
    }
  });
});
