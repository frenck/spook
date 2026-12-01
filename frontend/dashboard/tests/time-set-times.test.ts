import { describe, expect, it } from "vitest";
import type { HassEntity } from "@spook/shared/hass";
import {
  currentTime,
  dayPeriodsOf,
  fromZonedParts,
  kindOf,
  parseClockTime,
  timeCall,
  zoneName,
} from "../src/elements/time-set/times";

const entity = (
  entityId: string,
  state: string,
  attributes: Record<string, unknown> = {},
): HassEntity => ({
  entity_id: entityId,
  state,
  attributes,
  last_changed: "",
  last_updated: "",
});

const AMSTERDAM = "Europe/Amsterdam";

describe("which entities hold a time", () => {
  it("takes time and datetime entities", () => {
    expect(kindOf(entity("time.alarm", "07:30:00"))).toBe("time");
    expect(
      kindOf(entity("datetime.departure", "2026-12-01T06:30:00+00:00")),
    ).toBe("datetime");
  });

  it("takes a helper with a time, with or without a date", () => {
    expect(
      kindOf(
        entity("input_datetime.wake", "07:30:00", {
          has_date: false,
          has_time: true,
        }),
      ),
    ).toBe("input_datetime");
    expect(
      kindOf(
        entity("input_datetime.trip", "2026-12-01 07:30:00", {
          has_date: true,
          has_time: true,
        }),
      ),
    ).toBe("input_datetime");
  });

  it("leaves a helper with only a date, and everything else, alone", () => {
    expect(
      kindOf(
        entity("input_datetime.birthday", "2026-12-01", {
          has_date: true,
          has_time: false,
        }),
      ),
    ).toBeUndefined();
    expect(kindOf(entity("date.holiday", "2026-12-01"))).toBeUndefined();
    expect(kindOf(entity("sensor.time", "07:30"))).toBeUndefined();
  });
});

describe("reading a clock time", () => {
  it("reads hours and minutes, with or without seconds", () => {
    expect(parseClockTime("07:30")).toEqual({
      hours: 7,
      minutes: 30,
      seconds: 0,
    });
    expect(parseClockTime("23:59:59")).toEqual({
      hours: 23,
      minutes: 59,
      seconds: 59,
    });
    expect(parseClockTime("06:05:04.250000")).toEqual({
      hours: 6,
      minutes: 5,
      seconds: 4,
    });
  });

  it("refuses what is no time", () => {
    for (const text of ["", "24:00", "07:60", "7", "seven", "07:30:61"]) {
      expect(parseClockTime(text)).toBeUndefined();
    }
  });
});

describe("the time an entity holds", () => {
  it("shows a clock time as it is, whatever the time zone", () => {
    const alarm = entity("time.alarm", "07:30:15");
    expect(currentTime(alarm, "America/New_York")).toEqual({
      hours: 7,
      minutes: 30,
      seconds: 15,
    });
  });

  it("reads the time of a helper with a date", () => {
    const trip = entity("input_datetime.trip", "2026-12-01 18:45:00", {
      has_date: true,
      has_time: true,
    });
    expect(currentTime(trip, AMSTERDAM)).toEqual({
      hours: 18,
      minutes: 45,
      seconds: 0,
    });
  });

  it("shows a moment on the clock of the time zone it is looked at in", () => {
    const departure = entity("datetime.departure", "2026-12-01T06:30:00+00:00");
    expect(currentTime(departure, AMSTERDAM)).toEqual({
      hours: 7,
      minutes: 30,
      seconds: 0,
    });
    expect(currentTime(departure, "America/New_York")).toEqual({
      hours: 1,
      minutes: 30,
      seconds: 0,
    });
  });

  it("has none while unknown or unavailable", () => {
    expect(
      currentTime(entity("time.alarm", "unknown"), AMSTERDAM),
    ).toBeUndefined();
    expect(
      currentTime(entity("datetime.departure", "unavailable"), AMSTERDAM),
    ).toBeUndefined();
  });
});

describe("the action that sets it", () => {
  const time = { hours: 6, minutes: 45, seconds: 0 };

  it("sets a time entity", () => {
    expect(timeCall(entity("time.alarm", "07:30:00"), time, AMSTERDAM)).toEqual(
      {
        domain: "time",
        service: "set_value",
        data: { time: "06:45:00" },
      },
    );
  });

  it("gives a helper only the time, so it keeps its date", () => {
    for (const helper of [
      entity("input_datetime.wake", "07:30:00", {
        has_date: false,
        has_time: true,
      }),
      entity("input_datetime.trip", "2026-12-01 07:30:00", {
        has_date: true,
        has_time: true,
      }),
    ]) {
      expect(timeCall(helper, time, AMSTERDAM)).toEqual({
        domain: "input_datetime",
        service: "set_datetime",
        data: { time: "06:45:00" },
      });
    }
  });

  it("keeps the date of a moment in the time zone it is looked at in", () => {
    // 00:30 on the 2nd in Amsterdam is still the 1st in UTC.
    const departure = entity("datetime.departure", "2026-12-01T23:30:00+00:00");
    expect(
      timeCall(departure, { hours: 8, minutes: 0, seconds: 0 }, AMSTERDAM),
    ).toEqual({
      domain: "datetime",
      service: "set_value",
      data: { datetime: "2026-12-02T07:00:00Z" },
    });
    expect(
      timeCall(
        departure,
        { hours: 8, minutes: 0, seconds: 0 },
        "America/New_York",
      ),
    ).toEqual({
      domain: "datetime",
      service: "set_value",
      data: { datetime: "2026-12-01T13:00:00Z" },
    });
  });

  it("follows summer time on the day it is", () => {
    const departure = entity("datetime.departure", "2026-07-01T10:00:00+00:00");
    expect(
      timeCall(departure, { hours: 8, minutes: 0, seconds: 0 }, AMSTERDAM),
    ).toEqual(
      expect.objectContaining({
        data: { datetime: "2026-07-01T06:00:00Z" },
      }),
    );
  });

  it("has nothing to set on a moment it does not know", () => {
    expect(
      timeCall(entity("datetime.departure", "unknown"), time, AMSTERDAM),
    ).toBeUndefined();
  });
});

describe("time zones", () => {
  it("finds the moment on both sides of a change to summer time", () => {
    // Amsterdam moved its clocks forward on 29 March 2026, at 02:00.
    expect(
      fromZonedParts(
        { year: 2026, month: 3, day: 29, hours: 1, minutes: 30, seconds: 0 },
        AMSTERDAM,
      ).toISOString(),
    ).toBe("2026-03-29T00:30:00.000Z");
    expect(
      fromZonedParts(
        { year: 2026, month: 3, day: 29, hours: 3, minutes: 30, seconds: 0 },
        AMSTERDAM,
      ).toISOString(),
    ).toBe("2026-03-29T01:30:00.000Z");
  });

  it("names the time zone the way the language does", () => {
    const winter = new Date("2026-12-01T12:00:00Z");
    expect(zoneName(AMSTERDAM, "en-GB", winter)).toBe("CET");
    expect(zoneName("UTC", "en", winter)).toBe("UTC");
  });
});

describe("AM and PM", () => {
  it("are written the way the language writes them", () => {
    expect(dayPeriodsOf("en")).toEqual({ am: "AM", pm: "PM", first: false });
  });

  it("go before the hour in a language that puts them there", () => {
    expect(dayPeriodsOf("ko").first).toBe(true);
  });
});
