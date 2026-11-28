import { describe, expect, it } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import { fakeHass } from "../../shared/tests/fake-hass";
import { formatUntil } from "../src/elements/automation-actions/until";

// 13:30 in UTC is 14:30 in Amsterdam, in November.
const NOW = new Date("2026-11-28T09:00:00Z");
const TODAY = new Date("2026-11-28T13:30:00Z");

const hassWith = (
  locale: Partial<HomeAssistant["locale"]>,
  timeZone = "Europe/Amsterdam",
) =>
  fakeHass({
    locale: {
      language: "en-GB",
      time_format: "24",
      time_zone: "server",
      ...locale,
    },
    config: { time_zone: timeZone },
  });

describe("formatUntil", () => {
  it("says only the time, on the same day", () => {
    expect(formatUntil(hassWith({}), TODAY, NOW)).toBe("14:30");
  });

  it("follows the 12 or 24 hours the person picked", () => {
    expect(formatUntil(hassWith({ time_format: "12" }), TODAY, NOW)).toMatch(
      /^2:30\spm$/i,
    );
    expect(
      formatUntil(
        hassWith({ language: "en-US", time_format: "24" }),
        TODAY,
        NOW,
      ),
    ).toBe("14:30");
  });

  it("follows the language, when that is what decides", () => {
    expect(
      formatUntil(
        hassWith({ language: "en-US", time_format: "language" }),
        TODAY,
        NOW,
      ),
    ).toMatch(/^2:30\sPM$/);
    expect(
      formatUntil(
        hassWith({ language: "nl", time_format: "language" }),
        TODAY,
        NOW,
      ),
    ).toBe("14:30");
  });

  it("says the day too, when it is not today", () => {
    expect(
      formatUntil(hassWith({}), new Date("2026-11-29T07:00:00Z"), NOW),
    ).toBe("29 Nov, 8:00");
  });

  it("says the year too, when it is not this one", () => {
    expect(
      formatUntil(hassWith({}), new Date("2027-01-02T07:00:00Z"), NOW),
    ).toBe("2 Jan 2027, 8:00");
  });

  it("reads today in the time zone it writes in", () => {
    // 23:30 in UTC on the 28th is already the 29th in Tokyo.
    const lateTonight = new Date("2026-11-28T23:30:00Z");

    expect(formatUntil(hassWith({}, "UTC"), lateTonight, NOW)).toBe("23:30");
    expect(formatUntil(hassWith({}, "Asia/Tokyo"), lateTonight, NOW)).toBe(
      "29 Nov, 8:30",
    );
  });

  it("writes in the browser's time zone when the person asked for that", () => {
    const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const expected = new Intl.DateTimeFormat("en-GB", {
      hour: "numeric",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: browser,
    }).format(TODAY);

    // Home Assistant in a zone far from any test machine, so the two differ.
    const hass = hassWith({ time_zone: "local" }, "Pacific/Kiritimati");

    expect(formatUntil(hass, TODAY, TODAY)).toBe(expected);
  });
});
