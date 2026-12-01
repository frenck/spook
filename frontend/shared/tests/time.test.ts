import { describe, expect, it } from "vitest";
import { timeAgo, timeOptionsOf } from "../src/time";
import { fakeHass } from "./fake-hass";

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

describe("timeOptionsOf", () => {
  it("follows the server's time zone and the hours picked", () => {
    const hass = fakeHass({
      locale: { language: "en", time_format: "12", time_zone: "server" },
      config: { time_zone: "Asia/Tokyo" },
    });

    expect(timeOptionsOf(hass)).toEqual({
      timeZone: "Asia/Tokyo",
      hourCycle: "h12",
    });
  });

  it("writes 24 hours when that was picked", () => {
    expect(timeOptionsOf(fakeHass()).hourCycle).toBe("h23");
  });
});
