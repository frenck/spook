import { describe, expect, it } from "vitest";
import { MOODS, stateOf } from "../src/mood";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("stateOf", () => {
  it.each([
    [{ critical: 0, error: 0, warning: 0 }, "clear"],
    [{ critical: 0, error: 0, warning: 4 }, "warning"],
    [{ critical: 0, error: 1, warning: 4 }, "error"],
    [{ critical: 1, error: 0, warning: 0 }, "error"],
  ] as const)("is %o: %s", (counts, expected) => {
    expect(stateOf(counts)).toBe(expected);
  });

  it("has a face in spook.css for every state", () => {
    const faces = readFileSync(
      join(import.meta.dirname, "../../../design/spook/spook.css"),
      "utf8",
    );
    for (const mood of Object.values(MOODS)) {
      expect(faces).toContain(`[data-mood="${mood}"]`);
    }
  });
});
