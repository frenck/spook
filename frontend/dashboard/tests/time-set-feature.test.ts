import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import { fakeHass } from "../../shared/tests/fake-hass";
import definition from "../src/elements/time-set-feature";
import { register } from "../src/registration";

const TAG = "spook-time-set-feature";

// What a feature element is to the card that holds it.
type FeatureElement = HTMLElement & {
  hass?: HomeAssistant;
  context?: { entity_id?: string; area_id?: string };
  setConfig(config: Record<string, unknown>): void;
  updateComplete: Promise<boolean>;
};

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

const ALARM = entity("time.alarm", "07:30:00");
const WAKE = entity("input_datetime.wake", "06:15:00", {
  has_date: false,
  has_time: true,
});
const TRIP = entity("input_datetime.trip", "2026-12-01 18:45:00", {
  has_date: true,
  has_time: true,
});
const BIRTHDAY = entity("input_datetime.birthday", "2026-12-01", {
  has_date: true,
  has_time: false,
});
// 07:30 in Amsterdam, where the fake Home Assistant lives.
const DEPARTURE = entity("datetime.departure", "2026-12-01T06:30:00+00:00");

const hassWith = (
  entities: HassEntity[],
  overrides: Partial<HomeAssistant> = {},
) =>
  fakeHass({
    states: Object.fromEntries(
      entities.map((stateObj) => [stateObj.entity_id, stateObj]),
    ),
    callService: vi.fn().mockResolvedValue({}),
    ...overrides,
  });

const twelveHours = (entities: HassEntity[]) =>
  hassWith(entities, {
    locale: { language: "en", time_format: "12", time_zone: "server" },
  });

/** Puts the feature on a page, the way a tile does. */
const show = async (
  hass: HomeAssistant,
  entityId: string,
): Promise<FeatureElement> => {
  const element = document.createElement(TAG) as FeatureElement;
  element.setConfig({ type: `custom:${TAG}` });
  element.hass = hass;
  element.context = { entity_id: entityId };
  document.body.append(element);
  await element.updateComplete;
  return element;
};

const parts = (element: FeatureElement) => {
  const root = element.shadowRoot!;
  const field = (part: string) =>
    root.querySelector<HTMLInputElement>(`input[data-part="${part}"]`);
  return {
    hours: field("hours"),
    minutes: field("minutes"),
    seconds: field("seconds"),
    period: root.querySelector<HTMLButtonElement>(".period"),
    zone: root.querySelector(".zone"),
    set: root.querySelector<HTMLButtonElement>("button.set"),
    form: root.querySelector("form"),
  };
};

/** What the fields say, read the way somebody looking would. */
const shown = (element: FeatureElement): string => {
  const { hours, minutes, seconds, period } = parts(element);
  return [
    [hours, minutes, seconds]
      .filter(Boolean)
      .map((input) => input!.value)
      .join(":"),
    period?.textContent?.trim(),
  ]
    .filter(Boolean)
    .join(" ");
};

const type = async (
  element: FeatureElement,
  input: HTMLInputElement,
  text: string,
) => {
  input.value = text;
  input.dispatchEvent(new InputEvent("input"));
  await element.updateComplete;
};

const press = async (
  element: FeatureElement,
  target: HTMLElement,
  key: string,
) => {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  await element.updateComplete;
  return event;
};

/** Presses Enter in a field: the browser submits the form. */
const send = async (element: FeatureElement) => {
  parts(element).form!.requestSubmit();
  await element.updateComplete;
  // The call, and the render after it.
  await new Promise((resolve) => setTimeout(resolve));
  await element.updateComplete;
};

beforeAll(() => {
  register(definition);
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("in the features editor", () => {
  const isSupported = definition.isSupported!;
  const hass = hassWith([
    ALARM,
    WAKE,
    TRIP,
    BIRTHDAY,
    DEPARTURE,
    entity("date.holiday", "2026-12-25"),
  ]);

  it("is listed with the tag the naming rule asks for, without an editor", () => {
    expect(window.customCardFeatures).toContainEqual(
      expect.objectContaining({ type: TAG, configurable: false }),
    );
  });

  it("is offered on a tile of an entity that holds a time", () => {
    for (const stateObj of [ALARM, WAKE, TRIP, DEPARTURE]) {
      expect(isSupported(hass, { entity_id: stateObj.entity_id })).toBe(true);
    }
  });

  it("is not offered on a date alone, or on an area", () => {
    expect(isSupported(hass, { entity_id: BIRTHDAY.entity_id })).toBe(false);
    expect(isSupported(hass, { entity_id: "date.holiday" })).toBe(false);
    expect(isSupported(hass, { entity_id: "time.gone" })).toBe(false);
    expect(isSupported(hass, { area_id: "kitchen" })).toBe(false);
  });
});

describe("on a time entity", () => {
  it("shows the time it holds, with nothing to set yet", async () => {
    const element = await show(hassWith([ALARM]), ALARM.entity_id);

    expect(shown(element)).toBe("07:30");
    expect(parts(element).set!.disabled).toBe(true);
    expect(parts(element).zone).toBeNull();
  });

  it("sets what was typed, once, when asked", async () => {
    const hass = hassWith([ALARM]);
    const element = await show(hass, ALARM.entity_id);
    const { hours, minutes } = parts(element);

    await type(element, hours!, "06");
    await type(element, minutes!, "45");
    expect(hass.callService).not.toHaveBeenCalled();
    expect(parts(element).set!.disabled).toBe(false);

    await send(element);
    expect(hass.callService).toHaveBeenCalledOnce();
    expect(hass.callService).toHaveBeenCalledWith(
      "time",
      "set_value",
      { time: "06:45:00" },
      { entity_id: "time.alarm" },
    );
  });

  it("does not set the time it already holds", async () => {
    const hass = hassWith([ALARM]);
    const element = await show(hass, ALARM.entity_id);

    await type(element, parts(element).hours!, "07");
    expect(parts(element).set!.disabled).toBe(true);
    await send(element);
    expect(hass.callService).not.toHaveBeenCalled();
  });

  it("shows seconds only for a time that has them", async () => {
    const element = await show(
      hassWith([entity("time.alarm", "07:30:15")]),
      "time.alarm",
    );
    expect(shown(element)).toBe("07:30:15");
  });

  it("refuses what is no time, and sends nothing", async () => {
    const hass = hassWith([ALARM]);
    const element = await show(hass, ALARM.entity_id);

    await type(element, parts(element).minutes!, "75");
    expect(parts(element).form!.classList.contains("invalid")).toBe(true);
    expect(parts(element).set!.disabled).toBe(true);
    await send(element);
    expect(hass.callService).not.toHaveBeenCalled();
  });

  it("can be set while unknown", async () => {
    const hass = hassWith([entity("time.alarm", "unknown")]);
    const element = await show(hass, "time.alarm");
    expect(shown(element)).toBe(":");

    await type(element, parts(element).hours!, "05");
    await type(element, parts(element).minutes!, "00");
    await send(element);
    expect(hass.callService).toHaveBeenCalledWith(
      "time",
      "set_value",
      { time: "05:00:00" },
      { entity_id: "time.alarm" },
    );
  });

  it("is off while unavailable", async () => {
    const element = await show(
      hassWith([entity("time.alarm", "unavailable")]),
      "time.alarm",
    );
    expect(parts(element).hours!.disabled).toBe(true);
    expect(parts(element).set!.disabled).toBe(true);
  });

  it("keeps what was typed when Home Assistant refuses it", async () => {
    const hass = hassWith([ALARM], {
      callService: vi.fn().mockRejectedValue(new Error("refused")),
    });
    const element = await show(hass, ALARM.entity_id);

    await type(element, parts(element).hours!, "06");
    await send(element);
    expect(shown(element)).toBe("06:30");
    expect(parts(element).form!.classList.contains("invalid")).toBe(true);
  });
});

describe("with the keyboard", () => {
  it("counts a field up and down with the arrows, round the clock", async () => {
    const element = await show(hassWith([ALARM]), ALARM.entity_id);
    const { hours, minutes } = parts(element);

    await press(element, hours!, "ArrowUp");
    expect(shown(element)).toBe("08:30");
    await press(element, minutes!, "ArrowDown");
    expect(shown(element)).toBe("08:29");

    await type(element, hours!, "23");
    await press(element, hours!, "ArrowUp");
    expect(shown(element)).toBe("00:29");
  });

  it("moves on to the next field when no digit more fits", async () => {
    const element = await show(hassWith([ALARM]), ALARM.entity_id);
    const { hours, minutes } = parts(element);

    hours!.focus();
    await type(element, hours!, "7");
    // 7 cannot start a two digit hour.
    expect(element.shadowRoot!.activeElement).toBe(minutes);
  });

  it("waits for a second digit when one could follow", async () => {
    const element = await show(hassWith([ALARM]), ALARM.entity_id);
    const { hours } = parts(element);

    hours!.focus();
    await type(element, hours!, "1");
    expect(element.shadowRoot!.activeElement).toBe(hours);
  });

  it("goes back to the time the entity holds on Escape", async () => {
    const element = await show(hassWith([ALARM]), ALARM.entity_id);

    await type(element, parts(element).hours!, "09");
    await press(element, parts(element).hours!, "Escape");
    expect(shown(element)).toBe("07:30");
    expect(parts(element).set!.disabled).toBe(true);
  });

  it("keeps the tile's own tap action out of it", async () => {
    const element = await show(hassWith([ALARM]), ALARM.entity_id);
    const onTile = vi.fn();
    document.body.addEventListener("click", onTile);

    parts(element).hours!.click();
    expect(onTile).not.toHaveBeenCalled();
    document.body.removeEventListener("click", onTile);
  });
});

describe("on a 12 hour clock", () => {
  it("shows AM and PM, as picked in the profile", async () => {
    const element = await show(twelveHours([TRIP]), TRIP.entity_id);
    expect(shown(element)).toBe("06:45 PM");
  });

  it("shows midnight and noon as 12", async () => {
    const midnight = await show(
      twelveHours([entity("time.alarm", "00:05:00")]),
      "time.alarm",
    );
    expect(shown(midnight)).toBe("12:05 AM");
  });

  it("is named by the half of the day it shows", async () => {
    const element = await show(twelveHours([TRIP]), TRIP.entity_id);
    const { period } = parts(element);

    expect(period!.hasAttribute("aria-label")).toBe(false);
    expect(period!.textContent!.trim()).toBe("PM");
    expect(period!.title).not.toBe("");
  });

  it("switches the half of the day, and sets it in 24 hours", async () => {
    const hass = twelveHours([WAKE]);
    const element = await show(hass, WAKE.entity_id);

    parts(element).period!.click();
    await element.updateComplete;
    expect(shown(element)).toBe("06:15 PM");

    await send(element);
    expect(hass.callService).toHaveBeenCalledWith(
      "input_datetime",
      "set_datetime",
      { time: "18:15:00" },
      { entity_id: "input_datetime.wake" },
    );
  });

  it("sets the time on Enter in AM or PM, where the last digit lands", async () => {
    const hass = twelveHours([WAKE]);
    const element = await show(hass, WAKE.entity_id);

    parts(element).minutes!.focus();
    await type(element, parts(element).minutes!, "45");
    expect(element.shadowRoot!.activeElement).toBe(parts(element).period);

    await press(element, parts(element).period!, "Enter");
    await new Promise((resolve) => setTimeout(resolve));
    expect(hass.callService).toHaveBeenCalledWith(
      "input_datetime",
      "set_datetime",
      { time: "06:45:00" },
      { entity_id: "input_datetime.wake" },
    );
  });

  it("takes A and P from the keyboard", async () => {
    const element = await show(twelveHours([TRIP]), TRIP.entity_id);

    await press(element, parts(element).minutes!, "a");
    expect(shown(element)).toBe("06:45 AM");
  });

  it("refuses an hour no 12 hour clock has", async () => {
    const element = await show(twelveHours([TRIP]), TRIP.entity_id);

    await type(element, parts(element).hours!, "13");
    expect(parts(element).set!.disabled).toBe(true);
  });
});

describe("on a helper", () => {
  it("with a time only, sets the time", async () => {
    const hass = hassWith([WAKE]);
    const element = await show(hass, WAKE.entity_id);
    expect(shown(element)).toBe("06:15");

    await type(element, parts(element).minutes!, "20");
    await send(element);
    expect(hass.callService).toHaveBeenCalledWith(
      "input_datetime",
      "set_datetime",
      { time: "06:20:00" },
      { entity_id: "input_datetime.wake" },
    );
  });

  it("with a date and a time, sets the time and keeps the date", async () => {
    const hass = hassWith([TRIP]);
    const element = await show(hass, TRIP.entity_id);
    expect(shown(element)).toBe("18:45");

    await type(element, parts(element).hours!, "19");
    await send(element);
    expect(hass.callService).toHaveBeenCalledWith(
      "input_datetime",
      "set_datetime",
      { time: "19:45:00" },
      { entity_id: "input_datetime.trip" },
    );
  });

  it("with a date only, shows nothing", async () => {
    const element = await show(hassWith([BIRTHDAY]), BIRTHDAY.entity_id);
    expect(element.shadowRoot!.querySelector("form")).toBeNull();
  });
});

describe("on a datetime entity", () => {
  it("shows the moment in Home Assistant's time zone, and says which", async () => {
    const element = await show(hassWith([DEPARTURE]), DEPARTURE.entity_id);

    expect(shown(element)).toBe("07:30");
    expect(parts(element).zone!.getAttribute("title")).toBe("Europe/Amsterdam");
  });

  it("sets the new time on the same day, as a moment", async () => {
    const hass = hassWith([DEPARTURE]);
    const element = await show(hass, DEPARTURE.entity_id);

    await type(element, parts(element).hours!, "08");
    await send(element);
    expect(hass.callService).toHaveBeenCalledWith(
      "datetime",
      "set_value",
      { datetime: "2026-12-01T07:30:00Z" },
      { entity_id: "datetime.departure" },
    );
  });

  it("names the time zone as it is on the day of the moment", async () => {
    const summer = entity("datetime.departure", "2026-07-01T06:30:00+00:00");
    const element = await show(hassWith([summer]), summer.entity_id);

    expect(shown(element)).toBe("08:30");
    expect(parts(element).zone!.textContent!.trim()).toBe("GMT+2");
  });

  it("follows a profile that picked another time zone", async () => {
    const hass = hassWith([DEPARTURE], {
      config: { time_zone: "America/New_York" },
    });
    const element = await show(hass, DEPARTURE.entity_id);

    expect(shown(element)).toBe("01:30");
    expect(parts(element).zone!.getAttribute("title")).toBe("America/New_York");
  });

  it("is off while it holds no moment: there is no date to keep", async () => {
    const element = await show(
      hassWith([entity("datetime.departure", "unknown")]),
      "datetime.departure",
    );
    expect(parts(element).hours!.disabled).toBe(true);
  });
});

describe("while it is on its way", () => {
  it("leaves the fields alone, so what was sent is what they show", async () => {
    let answer!: () => void;
    const hass = hassWith([ALARM], {
      callService: vi.fn(
        () => new Promise((resolve) => (answer = () => resolve({}))),
      ),
    });
    const element = await show(hass, ALARM.entity_id);

    await type(element, parts(element).hours!, "06");
    parts(element).form!.requestSubmit();
    await element.updateComplete;

    await press(element, parts(element).hours!, "ArrowUp");
    await press(element, parts(element).minutes!, "ArrowDown");
    expect(shown(element)).toBe("06:30");

    answer();
  });

  it("leaves AM and PM alone too", async () => {
    const hass = twelveHours([WAKE]);
    hass.callService = vi.fn(() => new Promise(() => {}));
    const element = await show(hass, WAKE.entity_id);

    await type(element, parts(element).minutes!, "20");
    parts(element).form!.requestSubmit();
    await element.updateComplete;

    await press(element, parts(element).minutes!, "p");
    expect(shown(element)).toBe("06:20 AM");
  });
});

describe("on another entity", () => {
  it("forgets what was typed for the one before", async () => {
    const hass = hassWith([ALARM, WAKE]);
    const element = await show(hass, ALARM.entity_id);

    await type(element, parts(element).hours!, "09");
    element.context = { entity_id: WAKE.entity_id };
    await element.updateComplete;
    expect(shown(element)).toBe("06:15");
  });

  it("keeps what was typed when the card hands over the same entity again", async () => {
    const element = await show(hassWith([ALARM]), ALARM.entity_id);

    await type(element, parts(element).hours!, "09");
    element.context = { entity_id: ALARM.entity_id };
    await element.updateComplete;
    expect(shown(element)).toBe("09:30");
  });
});
