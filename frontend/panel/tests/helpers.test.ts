import { describe, expect, it } from "vitest";
import { countBySeverity, sortIssues } from "../src/composables/issues";
import { MOODS, stateOf } from "../src/mood";
import { timeAgo } from "../src/time";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { issue } from "./home-assistant";

describe("timeAgo", () => {
  const now = new Date("2026-11-28T12:00:00Z");

  it.each([
    ["2026-11-28T11:59:30Z", "now"],
    ["2026-11-28T11:55:00Z", "5 minutes ago"],
    ["2026-11-28T09:00:00Z", "3 hours ago"],
    ["2026-11-27T12:00:00Z", "yesterday"],
    ["2026-11-14T12:00:00Z", "2 weeks ago"],
    ["2025-11-01T12:00:00Z", "last year"],
  ])("says %s is %s", (date, expected) => {
    expect(timeAgo(date, "en", now)).toBe(expected);
  });

  it("speaks the language of the frontend", () => {
    expect(timeAgo("2026-11-25T12:00:00Z", "nl", now)).toBe("3 dagen geleden");
  });

  it("never says an issue is from the future", () => {
    expect(timeAgo("2026-11-28T12:05:00Z", "en", now)).toBe("now");
  });
});

describe("sortIssues", () => {
  it("puts the worst first, and the newest first within a severity", () => {
    const sorted = sortIssues([
      issue({ issue_id: "old", created: "2026-01-01T00:00:00+00:00" }),
      issue({ issue_id: "critical", severity: "critical" }),
      issue({ issue_id: "new", created: "2026-11-27T00:00:00+00:00" }),
      issue({ issue_id: "error", severity: "error" }),
    ]);

    expect(sorted.map((item) => item.issue_id)).toEqual([
      "critical",
      "error",
      "new",
      "old",
    ]);
  });
});

describe("countBySeverity", () => {
  it("counts open issues only", () => {
    expect(
      countBySeverity([
        issue(),
        issue({ severity: "error" }),
        issue({ ignored: true }),
      ]),
    ).toEqual({ critical: 0, error: 1, warning: 1 });
  });
});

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
