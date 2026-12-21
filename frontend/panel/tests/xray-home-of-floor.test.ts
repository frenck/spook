/**
 * The home cut down to one floor counts what is on that floor: its rooms,
 * its things, its hubs, services and what is switched off. Never the whole
 * home's numbers on a floor's page.
 */
import type {
  XrayArea,
  XrayDevice,
  XrayFloor,
} from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import { homeOfFloor, readHome } from "../src/xray";
import { xrayOverview } from "./home-assistant";

const device = (
  id: string,
  overrides: Partial<XrayDevice> = {},
): XrayDevice => ({
  id,
  name: id,
  kind: "device",
  integration: "test",
  hub: null,
  part_of: null,
  same_as: [],
  state: "ok",
  battery: null,
  domain: null,
  integration_name: null,
  battery_low: false,
  area_inherited: false,
  area_from_whole: false,
  icon: null,
  twin_of: null,
  ...overrides,
});

const floor = (id: string, areas: string[], outside = false): XrayFloor => ({
  id,
  name: id,
  level: null,
  icon: null,
  outside,
  position: 0,
  areas,
});

const area = (
  id: string,
  floorId: string | null,
  devices: string[],
): XrayArea => ({
  id,
  name: id,
  floor: floorId,
  icon: null,
  outside: false,
  outside_from: null,
  devices,
});

/**
 * Downstairs: a kitchen with a lamp, a coordinator, a plug switched off and
 * a weather service, and the leader of a bulb a second integration sees
 * too. That twin is listed in the attic, upstairs. Outside, the garden
 * floor: a shed with a hub of its own. The study upstairs is empty.
 */
const home = () =>
  readHome(
    xrayOverview({
      floors: [
        floor("up", ["attic", "study"]),
        floor("down", ["kitchen"]),
        floor("garden", ["shed"], true),
      ],
      areas: [
        area("attic", "up", ["bulb-hue", "fan"]),
        area("study", "up", []),
        area("kitchen", "down", [
          "lamp",
          "coordinator",
          "plug",
          "weather",
          "bulb",
        ]),
        area("shed", "garden", ["gateway"]),
      ],
      devices: [
        device("lamp"),
        device("coordinator", { kind: "hub" }),
        device("plug", { state: "disabled" }),
        device("weather", { kind: "service" }),
        device("bulb", { same_as: ["bulb-hue"] }),
        device("bulb-hue", { kind: "hub", same_as: ["bulb"], twin_of: "bulb" }),
        device("fan"),
        device("gateway", { kind: "hub" }),
      ],
      counts: {
        floors: 3,
        areas: 4,
        devices: 8,
        things: 7,
        entities: 40,
        hubs: 3,
        no_room: 0,
        services: 1,
        unavailable: 0,
        disabled: 1,
      },
    }),
  );

describe("homeOfFloor", () => {
  it("counts the things of the floor's rooms, not the whole home's", () => {
    const down = homeOfFloor(home(), "down")!;

    // The lamp, the coordinator, the plug and the bulb: the weather is a
    // service, counted apart.
    expect(down.counts).toEqual({
      floors: null,
      areas: 1,
      devices: 4,
      // The overview has no entities per room: a floor does not count them.
      entities: null,
      // The coordinator, and the bulb: its twin is a hub, so the thing is.
      hubs: 2,
      services: 1,
    });
    expect(down.off).toBe(1);
  });

  it("counts a twin on the floor of its leader, where its square is", () => {
    // The bulb's twin is listed in the attic. The thing is drawn once, in
    // the kitchen of its leader, so upstairs counts the fan only.
    const up = homeOfFloor(home(), "up")!;

    expect(up.counts.devices).toBe(1);
    expect(up.counts.hubs).toBe(0);
    expect(up.counts.areas).toBe(2);
    expect(up.floors[0]!.areas.map((each) => each.devices.length)).toEqual([
      1, 0,
    ]);
  });

  it("counts an outside floor the way it counts any other", () => {
    const garden = homeOfFloor(home(), "garden")!;

    expect(garden.counts).toEqual({
      floors: null,
      areas: 1,
      devices: 1,
      entities: null,
      hubs: 1,
      services: 0,
    });
    expect(garden.off).toBe(0);
  });

  it("leaves the whole home's counts as they are", () => {
    expect(home().counts).toEqual({
      floors: 3,
      areas: 4,
      devices: 6,
      entities: 40,
      hubs: 3,
      services: 1,
    });
  });

  it("leaves out what is switched off without a room: it is drawn nowhere", () => {
    // A mower of a cloud account, disabled as it is not used here: the
    // backend leaves it off No room yet, so it has no square to count.
    const overview = xrayOverview({
      floors: [floor("down", ["kitchen"])],
      areas: [area("kitchen", "down", ["lamp", "plug"])],
      devices: [
        device("lamp"),
        device("plug", { state: "disabled" }),
        device("mower", { state: "disabled" }),
        device("button"),
      ],
      no_room: ["button"],
    });

    const whole = readHome(overview);

    expect(whole.counts.devices).toBe(3);
    // The plug in the kitchen, never the mower.
    expect(whole.off).toBe(1);
    expect(whole.noRoom.map((each) => each.id)).toEqual(["button"]);
  });
});
