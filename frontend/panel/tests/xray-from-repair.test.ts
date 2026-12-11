/** Where "Show in X-ray" leads for a repair, by what Problems says of it. */
import type { XrayProblemRepair } from "@spook/shared/websocket/xray-problems";
import { describe, expect, it } from "vitest";
import {
  backQuery,
  fromRepairQuery,
  repairKey,
  withFromView,
  xrayPathFor,
} from "../src/composables/xray-from-repair";

const KEY = "spook.some_repair";
const FROM = "repair=spook.some_repair";

const repair = (
  overrides: Partial<XrayProblemRepair> = {},
): XrayProblemRepair => ({
  domain: "spook",
  issue_id: "some_repair",
  spook: true,
  issue_domain: null,
  severity: "warning",
  translation_key: null,
  placeholders: {},
  created: "2026-12-07T07:00:00Z",
  placed_by: null,
  owner: null,
  names: [],
  gone: [],
  gone_kinds: {},
  devices: [],
  areas: [],
  floors: [],
  link: "/config/repairs",
  ...overrides,
});

describe("where Show in X-ray leads", () => {
  it("keys a repair by its integration and issue ID, the way Problems does", () => {
    expect(repairKey({ domain: "spook", issue_id: "empty_floors_attic" })).toBe(
      "spook.empty_floors_attic",
    );
  });

  it("opens an automation or a script on its own page, even placed nowhere", () => {
    for (const id of ["automation.movie_night", "script.goodnight"]) {
      expect(xrayPathFor(KEY, repair({ owner: { kind: "entity", id } }))).toBe(
        `/xray/place/${id}?${FROM}`,
      );
    }
  });

  it("opens one device under Problems", () => {
    expect(
      xrayPathFor(KEY, repair({ devices: ["lamp"], areas: ["hallway"] })),
    ).toBe(`/xray/device/lamp?lens=problems&${FROM}`);
  });

  it("opens one device even when a part of it has no room", () => {
    expect(
      xrayPathFor(KEY, repair({ devices: ["lamp"], areas: [null, "kitchen"] })),
    ).toBe(`/xray/device/lamp?lens=problems&${FROM}`);
    // Without a device, the room cannot show the part with no room.
    expect(xrayPathFor(KEY, repair({ areas: [null, "kitchen"] }))).toBe(
      `/xray?lens=problems&view=picture&filter=repairs&${FROM}`,
    );
  });

  it("opens one room under Problems", () => {
    expect(xrayPathFor(KEY, repair({ areas: ["hallway"] }))).toBe(
      `/xray/area/hallway?lens=problems&${FROM}`,
    );
  });

  it("opens one floor, repairs only, for a repair on that floor and in no room", () => {
    expect(
      xrayPathFor(
        KEY,
        repair({ owner: { kind: "floor", id: "attic" }, floors: ["attic"] }),
      ),
    ).toBe(
      `/xray/floor/attic?lens=problems&view=picture&filter=repairs&${FROM}`,
    );
  });

  it("opens the whole home, repairs only, for more rooms, more floors, a floor and a room, or No room yet", () => {
    const home = `/xray?lens=problems&view=picture&filter=repairs&${FROM}`;
    expect(xrayPathFor(KEY, repair({ areas: ["hallway", "kitchen"] }))).toBe(
      home,
    );
    expect(xrayPathFor(KEY, repair({ floors: ["attic", "ground"] }))).toBe(
      home,
    );
    // Which floor the room is on is not known here: the whole home.
    expect(
      xrayPathFor(KEY, repair({ areas: ["hallway"], floors: ["attic"] })),
    ).toBe(home);
    expect(xrayPathFor(KEY, repair({ areas: [null], floors: ["attic"] }))).toBe(
      home,
    );
    expect(xrayPathFor(KEY, repair({ areas: [null] }))).toBe(home);
    // A device and a floor: the device page would drop the floor.
    expect(
      xrayPathFor(
        KEY,
        repair({ devices: ["lamp"], areas: ["hallway"], floors: ["attic"] }),
      ),
    ).toBe(home);
    // Two devices are not one device page.
    expect(
      xrayPathFor(KEY, repair({ devices: ["a", "b"], areas: ["hallway"] })),
    ).toBe(`/xray/area/hallway?lens=problems&${FROM}`);
  });

  it("offers nothing for a repair outside the house that is not an automation or a script", () => {
    expect(xrayPathFor(KEY, repair())).toBeUndefined();
    expect(
      xrayPathFor(
        KEY,
        repair({ owner: { kind: "entity", id: "person.somebody" } }),
      ),
    ).toBeUndefined();
    expect(
      xrayPathFor(
        KEY,
        repair({ owner: { kind: "dashboard", id: "lovelace" } }),
      ),
    ).toBeUndefined();
  });
});

describe("the view of Findings it came from", () => {
  it("goes into X-ray only when it is not By thing", () => {
    expect(withFromView("/xray/place/automation.hall?repair=k", "thing")).toBe(
      "/xray/place/automation.hall?repair=k",
    );
    expect(withFromView("/xray/place/automation.hall?repair=k", "urgent")).toBe(
      "/xray/place/automation.hall?repair=k&repair_view=urgent",
    );
    expect(withFromView("/xray/place/automation.hall?repair=k", "room")).toBe(
      "/xray/place/automation.hall?repair=k&repair_view=room",
    );
    expect(withFromView(undefined, "urgent")).toBeUndefined();
  });

  it("stays from one page of X-ray to the next", () => {
    expect(
      fromRepairQuery({
        repair: "spook.one",
        repair_view: "urgent",
        lens: "x",
      }),
    ).toEqual({ repair: "spook.one", repair_view: "urgent" });
    expect(fromRepairQuery({ lens: "x" })).toEqual({});
  });

  it("leads back to it, and to By thing without anything in the address", () => {
    expect(backQuery("spook.one", { repair_view: "urgent" })).toEqual({
      view: "urgent",
      repair: "spook.one",
    });
    expect(backQuery("spook.one", { repair_view: "room" })).toEqual({
      view: "room",
      repair: "spook.one",
    });
    expect(backQuery("spook.one", {})).toEqual({ repair: "spook.one" });
    expect(backQuery("spook.one", { repair_view: "nonsense" })).toEqual({
      repair: "spook.one",
    });
  });
});
