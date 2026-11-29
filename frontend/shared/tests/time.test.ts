import { describe, expect, it } from "vitest";
import { timeAgo } from "../src/time";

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
