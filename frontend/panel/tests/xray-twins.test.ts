/**
 * Twins: one physical thing that two integrations report. The leader names
 * it and says where it is; what it is comes from one of them, the same one
 * on every page.
 */
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import { readThings, withTwins } from "../src/xray";
import { readRoom } from "../src/xray-area";
import { rowsOf } from "../src/xray-no-room";
import { areaAnswer, areaDevice } from "./xray-area-fixtures";
import { xrayOverview } from "./home-assistant";

const device = (
  id: string,
  overrides: Partial<XrayDevice> = {},
): XrayDevice => ({
  id,
  name: id,
  kind: "device",
  integration: "zha",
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

describe("what a twin is", () => {
  it("takes what it is from the twin that says, when the leader does not", () => {
    const thing = withTwins(device("router", { same_as: ["lamp"] }), [
      device("lamp", {
        twin_of: "router",
        domain: "light",
        icon: "mdi:ceiling-light",
      }),
    ]);

    expect(thing).toMatchObject({
      id: "router",
      name: "router",
      domain: "light",
      icon: "mdi:ceiling-light",
    });
  });

  it("keeps the leader's when it says what it is", () => {
    const thing = withTwins(
      device("lamp", { domain: "light", icon: "mdi:lamp" }),
      [device("cast", { twin_of: "lamp", domain: "media_player" })],
    );

    expect(thing).toMatchObject({ domain: "light", icon: "mdi:lamp" });
  });

  it("takes the device class and icon from the same twin as the domain", () => {
    // The icon sits on the leader, which says nothing of what it is. It
    // stays with the leader: a motion sensor gets the sensor's own.
    const thing = withTwins(
      device("bridge", { icon: "mdi:router-wireless", same_as: ["motion"] }),
      [
        device("motion", {
          twin_of: "bridge",
          domain: "binary_sensor",
          device_class: "motion",
        }),
      ],
    );

    expect(thing).toMatchObject({
      domain: "binary_sensor",
      device_class: "motion",
      icon: null,
    });
  });

  it("reads the leader first on the page of a twin", () => {
    // Asked for the switch twin: the thing is still the leader's light, the
    // way its room draws it.
    const thing = withTwins(
      device("plug", { twin_of: "lamp", domain: "switch" }),
      [device("lamp", { domain: "light", icon: "mdi:lamp" })],
    );

    expect(thing).toMatchObject({
      id: "plug",
      domain: "light",
      icon: "mdi:lamp",
    });
  });

  it("takes the first twin by ID when several say", () => {
    const thing = withTwins(device("leader"), [
      device("twin-b", { twin_of: "leader", domain: "switch" }),
      device("twin-a", { twin_of: "leader", domain: "light" }),
    ]);

    expect(thing.domain).toBe("light");
  });

  it("is a hub when a twin is, with the rest of the group's reading", () => {
    const thing = withTwins(
      device("bridge", { state: "disabled", battery: 80 }),
      [
        device("bridge-hue", {
          twin_of: "bridge",
          kind: "hub",
          battery: 20,
          battery_low: true,
        }),
      ],
    );

    expect(thing).toMatchObject({
      kind: "hub",
      state: "ok",
      battery: 20,
      battery_low: true,
    });
  });
});

describe("the things of a home", () => {
  it("gives a twin's ID the same thing as its leader's", () => {
    const things = readThings(
      xrayOverview({
        devices: [
          device("router", { same_as: ["lamp"] }),
          device("lamp", {
            twin_of: "router",
            same_as: ["router"],
            domain: "light",
          }),
          device("plug", { domain: "switch" }),
        ],
      }),
    );

    expect(things.get("lamp")).toBe(things.get("router"));
    expect(things.get("router")).toMatchObject({
      id: "router",
      domain: "light",
    });
    expect(things.get("plug")).toMatchObject({ id: "plug", domain: "switch" });
  });
});

describe("a twin in a room", () => {
  it("groups and draws it by the twin that says what it is", () => {
    const room = readRoom(
      areaAnswer({
        devices: [
          areaDevice("router", { same_as: ["lamp"] }),
          areaDevice("lamp", {
            twin_of: "router",
            same_as: ["router"],
            domain: "light",
            icon: "mdi:ceiling-light",
          }),
        ],
      }),
    );

    const [tile] = room.groups.flatMap((group) => group.devices);
    expect(room.groups.map((group) => group.key)).toEqual(["lights"]);
    expect(tile).toMatchObject({
      id: "router",
      domain: "light",
      icon: "mdi:ceiling-light",
    });
  });
});

describe("a twin without a room", () => {
  it("lists it by the twin that says what it is", () => {
    const [row] = rowsOf(
      areaAnswer({
        devices: [
          areaDevice("router", { same_as: ["lamp"] }),
          areaDevice("lamp", {
            twin_of: "router",
            same_as: ["router"],
            domain: "light",
            icon: "mdi:ceiling-light",
          }),
        ],
      }),
    );

    expect(row).toMatchObject({
      id: "router",
      domain: "light",
      icon: "mdi:ceiling-light",
    });
  });
});
