/**
 * The marks of What uses it, as the stylesheet writes them. jsdom draws no
 * CSS, so the rules are read from the sheet as written.
 *
 * In a home of 200 devices, the step that has to show is the one from used
 * to found nowhere, not the one from three places to four.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(
  join(import.meta.dirname, "../src/assets/xray-uses.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//gu, "");

/** The declarations of the rule for one mark, empty when it has none. */
const ruleOf = (mark: string): string =>
  new RegExp(
    String.raw`\.xray-uses-chip\[data-use="${mark}"\]\s*\{([^}]*)\}`,
    "u",
  ).exec(css)?.[1] ?? "";

describe("the marks of What uses it", () => {
  it("tints a thing something uses, so it stands apart from one found nowhere", () => {
    const used = ruleOf("used");

    expect(used).toMatch(/background:[^;]*var\(--xray-fill\)/u);
    expect(used).toMatch(/color:\s*var\(--xray-primary\)/u);
  });

  it("keeps found nowhere neutral: no fill, no warm colour", () => {
    const nowhere = ruleOf("nowhere");

    expect(nowhere).toMatch(/background:\s*transparent/u);
    expect(nowhere).toMatch(/border-style:\s*dashed/u);
    expect(nowhere).not.toMatch(/--xray-fill|warning|error|orange|red/u);
  });
});
