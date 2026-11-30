import { describe, expect, it } from "vitest";
import { faceOf, LOOKING_FACE } from "../src/happiness";
import { stateOf } from "../src/mood";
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
});

describe("faceOf", () => {
  it("has a face in spook.css for every mood, and for looking", () => {
    const faces = readFileSync(
      join(import.meta.dirname, "../../../design/spook/spook.css"),
      "utf8",
    );
    const moods = [
      "over_the_moon",
      "happy",
      "okay",
      "uneasy",
      "spooked",
    ] as const;
    for (const face of [...moods.map(faceOf), LOOKING_FACE]) {
      expect(faces).toContain(`[data-mood="${face}"]`);
    }
  });

  it("stays calm without a mood, or with one it does not know", () => {
    expect(faceOf(null)).toBe("content");
    expect(faceOf("delighted" as never)).toBe("content");
  });
});
