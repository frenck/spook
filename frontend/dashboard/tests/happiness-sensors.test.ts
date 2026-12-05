import { describe, expect, it } from "vitest";
import {
  LENSES,
  LOOKING_FACE,
  findSensors,
  readHappiness,
} from "../src/elements/happiness/sensors";
import {
  HAPPINESS,
  HAPPY_HOME,
  MOOD,
  happinessHass,
  lensId,
} from "./happiness-hass";

describe("finding the sensors", () => {
  it("goes by Spook's translation keys, not by entity ID", () => {
    const sensors = findSensors(happinessHass());

    expect(sensors.mood).toBe(MOOD);
    expect(sensors.lenses).toEqual({
      configuration: lensId("configuration"),
      reliable: lensId("reliable"),
      up_to_date: lensId("up_to_date"),
      recoverable: lensId("recoverable"),
      secure: lensId("secure"),
      system: lensId("system"),
    });
  });

  it("finds the happiness sensor as the one without a key on their device", () => {
    expect(findSensors(happinessHass()).happiness).toBe(HAPPINESS);
  });

  it("still finds it with only one lens left to point at the device", () => {
    const disabled = [
      MOOD,
      ...["reliable", "up_to_date", "recoverable", "secure", "system"].map(
        lensId,
      ),
    ];

    expect(findSensors(happinessHass({ disabled })).happiness).toBe(HAPPINESS);
  });

  it("finds the happiness sensor on its own, once Spook has looked", () => {
    const disabled = [MOOD, ...LENSES.map(lensId)];

    expect(
      findSensors(happinessHass({ happiness: "88", disabled })).happiness,
    ).toBe(HAPPINESS);
    expect(readHappiness(happinessHass({ happiness: "88", disabled }))).toEqual(
      expect.objectContaining({ status: "known", face: "happy" }),
    );
  });

  it("leaves a disabled sensor out", () => {
    const sensors = findSensors(
      happinessHass({ disabled: [lensId("secure")] }),
    );

    expect(sensors.lenses.secure).toBeUndefined();
    expect(sensors.lenses.system).toBe(lensId("system"));
  });
});

describe("reading them", () => {
  it("is still looking while the number is unknown, with no lenses", () => {
    const reading = readHappiness(happinessHass());

    expect(reading.status).toBe("looking");
    expect(reading.face).toBe(LOOKING_FACE);
    expect(reading.lenses).toEqual([]);
  });

  it("is still looking while Spook reloads", () => {
    const reading = readHappiness(
      happinessHass({ happiness: "unavailable", mood: "unavailable" }),
    );

    expect(reading.status).toBe("looking");
  });

  it("wears the face of the mood, and counts what failed per lens", () => {
    const reading = readHappiness(happinessHass(HAPPY_HOME));

    expect(reading.status).toBe("known");
    expect(reading.face).toBe("happy");
    expect(
      reading.lenses.map((row) => [row.lens, row.score, row.failed]),
    ).toEqual([
      ["configuration", 80, 2],
      ["reliable", 100, 0],
      ["up_to_date", 100, 0],
      ["recoverable", 50, 1],
      ["secure", 100, 0],
      ["system", 100, 0],
    ]);
  });

  it("calls okay content, the face the drawing has for it", () => {
    const reading = readHappiness(
      happinessHass({ happiness: "80", mood: "okay" }),
    );

    expect(reading.face).toBe("content");
  });

  it("takes the face from the number when the mood sensor is disabled", () => {
    const face = (happiness: string) =>
      readHappiness(happinessHass({ happiness, disabled: [MOOD] })).face;

    expect(face("95")).toBe("over-the-moon");
    expect(face("94")).toBe("happy");
    expect(face("75")).toBe("content");
    expect(face("60")).toBe("uneasy");
    expect(face("59")).toBe("spooked");
  });

  it("goes by the mood alone when the happiness sensor is disabled", () => {
    const reading = readHappiness(
      happinessHass({ mood: "uneasy", disabled: [HAPPINESS] }),
    );

    expect(reading.status).toBe("known");
    expect(reading.happiness).toBeUndefined();
    expect(reading.face).toBe("uneasy");
  });

  it("leaves a lens without a score of its own unscored, not 0", () => {
    const reading = readHappiness(
      happinessHass({
        ...HAPPY_HOME,
        lenses: { ...HAPPY_HOME.lenses, secure: "unknown" },
      }),
    );

    expect(reading.lenses.find((row) => row.lens === "secure")?.score).toBe(
      undefined,
    );
  });

  it("says when none of the sensors are there", () => {
    const hass = happinessHass();
    const reading = readHappiness({ ...hass, entities: {}, states: {} });

    expect(reading.status).toBe("missing");
  });
});

describe("one sensor without a word for a moment", () => {
  it("leaves out a mood that is unavailable next to a number", () => {
    const reading = readHappiness(
      happinessHass({ happiness: "87", mood: "unavailable" }),
    );

    expect(reading.status).toBe("known");
    expect(reading.mood).toBeUndefined();
    expect(reading.face).toBe("happy");
  });

  it("leaves out a number that is unavailable next to a mood", () => {
    const reading = readHappiness(
      happinessHass({ happiness: "unavailable", mood: "uneasy" }),
    );

    expect(reading.status).toBe("known");
    expect(reading.happiness).toBeUndefined();
    expect(reading.face).toBe("uneasy");
    expect(reading.moreInfo?.entity_id).toBe(MOOD);
  });
});

describe("a home where nothing counts", () => {
  it("is done looking, without a number or a mood, and keeps the lenses", () => {
    const reading = readHappiness(happinessHass({ looked: true }));

    expect(reading.status).toBe("known");
    expect(reading.happiness).toBeUndefined();
    expect(reading.mood).toBeUndefined();
    expect(reading.face).toBe("content");
    expect(reading.lenses.map((row) => row.score)).toEqual(
      LENSES.map(() => undefined),
    );
  });

  it("shows the lenses with only the lens sensors left", () => {
    const reading = readHappiness(
      happinessHass({ ...HAPPY_HOME, disabled: [HAPPINESS, MOOD] }),
    );

    expect(reading.status).toBe("known");
    expect(reading.lenses.map((row) => row.score)).toEqual([
      80, 100, 100, 50, 100, 100,
    ]);
  });

  it("is still looking while Spook reloads, even after a look", () => {
    const reading = readHappiness(
      happinessHass({
        happiness: "unavailable",
        mood: "unavailable",
        looked: true,
        lenses: Object.fromEntries(LENSES.map((lens) => [lens, "unavailable"])),
      }),
    );

    expect(reading.status).toBe("looking");
  });
});
