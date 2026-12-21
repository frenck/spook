/**
 * What is marked outside, in the picture of Rooms and the lenses that draw
 * the same house: beside the house in a column when it fits, under it in
 * rows when it does not, and never further right than the frame. Each area
 * drawn once, read in the order the eye reads it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import type { XrayProblemRepair } from "@spook/shared/websocket/xray-problems";
import type { XrayReach } from "@spook/shared/websocket/xray-reach";
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cornerHeight,
  GAP,
  homeOfFloor,
  layoutHome,
  minWidth,
  readHome,
  tileHeight,
  type DrawnArea,
  type Home,
  type Layout,
  type Sizes,
} from "../src/xray";
import { LOOK_NARROWEST, layoutLook } from "../src/xray-look-layout";
import {
  homeAssistant,
  mountPanel,
  problemsAnswer,
  xrayOverview,
} from "./home-assistant";

afterEach(() => {
  vi.restoreAllMocks();
});
enableAutoUnmount(afterEach);

const SQUARES: Sizes = { tile: tileHeight, corner: cornerHeight };
// As Rooms asks it: a room with things in it gets the width for squares.
const hasDevices = (area: DrawnArea) => area.devices.length > 0;

const device = (id: string): XrayDevice => ({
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
});

interface Room {
  id: string;
  floor: string | null;
  outside?: "area" | "floor";
  devices?: number;
}

/**
 * A home of these floors, top first, and these rooms. A floor in
 * `outsideFloors` is marked outside, and its rooms with it. One thing in no
 * room, always.
 */
const overviewOf = (
  floors: string[],
  rooms: Room[],
  outsideFloors: string[] = [],
): XrayOverview => {
  const areas = rooms.map((room) => {
    const from =
      room.outside ??
      (room.floor && outsideFloors.includes(room.floor) ? "floor" : null);
    return {
      id: room.id,
      name: room.id,
      floor: room.floor,
      icon: null,
      outside: from !== null,
      outside_from: from,
      devices: Array.from(
        { length: room.devices ?? 3 },
        (_, index) => `${room.id}-${index}`,
      ),
    };
  });
  const devices = [
    ...areas.flatMap((area) => area.devices.map(device)),
    device("stick"),
  ];
  return xrayOverview({
    floors: floors.map((id, index) => ({
      id,
      name: id,
      level: floors.length - index,
      icon: null,
      outside: outsideFloors.includes(id),
      position: index,
      areas: rooms.filter((room) => room.floor === id).map((room) => room.id),
    })),
    areas,
    devices,
    no_room: ["stick"],
    counts: {
      floors: floors.length,
      areas: areas.length,
      devices: devices.length,
      things: devices.length,
      entities: devices.length,
      hubs: 0,
      no_room: 1,
      services: 0,
      unavailable: 0,
      disabled: 0,
    },
  });
};

/**
 * Three floors, a terrace marked outside downstairs, a garden marked
 * outside and a shed on no floor. The house is taller than its column.
 */
const terraceHome = (): XrayOverview =>
  overviewOf(
    ["attic", "up", "down"],
    [
      { id: "loft", floor: "attic" },
      { id: "bedroom", floor: "up" },
      { id: "bathroom", floor: "up" },
      { id: "kitchen", floor: "down" },
      { id: "living", floor: "down" },
      { id: "hall", floor: "down" },
      { id: "toilet", floor: "down" },
      { id: "terrace", floor: "down", outside: "area" },
      { id: "garden", floor: null, outside: "area" },
      { id: "shed", floor: null },
    ],
  );

const look = (
  home: Home,
  frame: number,
  outsideBeside = true,
  outsideCaptions = true,
): Layout =>
  layoutLook(home, SQUARES, frame, hasDevices, () => undefined, {
    outsideBeside,
    outsideCaptions,
  });

const tileOf = (layout: Layout, id: string) =>
  layout.tiles.find((tile) => tile.area.id === id)!;

/** Everything drawn as a box: tiles, heads, captions, No room yet. */
const boxesOf = (layout: Layout) => [
  ...layout.tiles,
  ...(layout.corner ? [layout.corner] : []),
  ...(layout.looseHead ? [layout.looseHead] : []),
  ...(layout.outside
    ? [
        layout.outside.head,
        ...layout.outside.parts.flatMap((part) => [
          ...(part.caption ? [part.caption] : []),
          ...(part.empty ? [part.empty] : []),
        ]),
      ]
    : []),
  ...(layout.nothingInside ?? []),
];

const wallOf = (layout: Layout) => {
  const wall = layout.lines.find((line) => line.kind === "wall")!;
  const [, left, , ground, right] = wall.d
    .match(/M([\d.]+) ([\d.]+)V([\d.]+)H([\d.]+)/)!
    .map(Number);
  return { left: left!, ground: ground!, right: right! };
};

describe("what is marked outside, in the house of Rooms", () => {
  it("stays in its storey for a lens that does not ask for it", () => {
    const home = readHome(terraceHome());
    const layout = look(home, 1100, false);

    expect(layout.outside).toBeUndefined();
    expect(layout.nothingInside).toBeUndefined();
    expect(tileOf(layout, "terrace").outside).toBe(false);
    expect(layout.looseHead).toBeDefined();
    expect(tileOf(layout, "garden").outside).toBe(true);
  });

  it("stands in a column beside the house, on the same ground", () => {
    const home = readHome(terraceHome());
    const layout = look(home, 1100);
    const wall = wallOf(layout);

    expect(layout.outside?.beside).toBe(true);
    const terrace = tileOf(layout, "terrace");
    expect(terrace.outside).toBe(true);
    expect(terrace.x).toBeGreaterThan(wall.right);
    // Its floor first, top first, then the areas on no floor, last.
    expect(layout.outside?.parts.map((part) => part.floor?.id)).toEqual([
      "down",
      undefined,
    ]);
    expect(layout.outside?.parts[0]?.caption).toBeDefined();
    expect(layout.outside?.parts[1]?.caption).toBeUndefined();
    // On the ground, under its head, never above the wall.
    const garden = tileOf(layout, "garden");
    expect(garden.y + garden.height).toBeLessThanOrEqual(wall.ground);
    expect(layout.outside!.head.y).toBeGreaterThanOrEqual(0);
    // The shed is not marked: under the house, on no floor, as ever.
    expect(layout.looseHead).toBeDefined();
    expect(tileOf(layout, "shed").y).toBeGreaterThan(wall.ground);
    // The floor keeps its name beside its storey, and its count.
    expect(layout.rails.map((rail) => rail.floor.id)).toEqual([
      "attic",
      "up",
      "down",
    ]);
  });

  it("draws every area once", () => {
    const home = readHome(terraceHome());
    for (const frame of [390, 700, 1100, 1600]) {
      const ids = look(home, frame).tiles.map((tile) => tile.area.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect([...ids].sort()).toEqual(
        [
          "bathroom",
          "bedroom",
          "garden",
          "hall",
          "kitchen",
          "living",
          "loft",
          "shed",
          "terrace",
          "toilet",
        ].sort(),
      );
    }
  });

  it("never reaches further right than the frame, beside or under it", () => {
    const many = overviewOf(
      ["up", "down"],
      [
        { id: "bedroom", floor: "up" },
        { id: "kitchen", floor: "down" },
        ...Array.from({ length: 6 }, (_, index) => ({
          id: `yard-${index}`,
          floor: "down",
          outside: "area" as const,
          devices: 12,
        })),
      ],
    );
    for (const overview of [terraceHome(), many]) {
      const home = readHome(overview);
      for (let frame = 360; frame <= 1800; frame += 40) {
        const layout = look(home, frame);
        expect(layout.width).toBeLessThanOrEqual(frame);
        for (const box of boxesOf(layout)) {
          expect(box.x + box.width).toBeLessThanOrEqual(layout.width);
        }
      }
    }
  });

  it("goes under the house, as rows, when the column is taller than the wall", () => {
    const home = readHome(
      overviewOf(
        ["up", "down"],
        [
          { id: "bedroom", floor: "up" },
          { id: "kitchen", floor: "down" },
          ...Array.from({ length: 6 }, (_, index) => ({
            id: `yard-${index}`,
            floor: "down",
            outside: "area" as const,
          })),
        ],
      ),
    );
    const layout = look(home, 1100);
    const wall = wallOf(layout);

    expect(layout.outside?.beside).toBe(false);
    expect(layout.outside!.head.y).toBeGreaterThan(wall.ground);
    for (let index = 0; index < 6; index++) {
      const yard = tileOf(layout, `yard-${index}`);
      expect(yard.y).toBeGreaterThan(wall.ground);
      expect(yard.x + yard.width).toBeLessThanOrEqual(wall.right);
    }
  });

  it("never squeezes the house to one room wide to fit the column", () => {
    // A pane a bit wider than a 1440 screen leaves beside the side panel:
    // room for a column of one room wide, and a house of one more.
    const home = readHome(terraceHome());
    const layout = look(home, 880);

    expect(layout.outside?.beside).toBe(false);
    const kitchen = tileOf(layout, "kitchen");
    const living = tileOf(layout, "living");
    expect(living.y).toBe(kitchen.y);
  });

  it("never squeezes the house to one room wide, long names and all", () => {
    // Long names make rooms wider than their narrowest: two of them side by
    // side need more than two rooms at their narrowest.
    const home = readHome(
      overviewOf(
        ["down"],
        [
          { id: "the-big-living-room-at-the-front", floor: "down", devices: 1 },
          {
            id: "the-kitchen-with-the-long-counter",
            floor: "down",
            devices: 1,
          },
          { id: "garden", floor: null, outside: "area", devices: 1 },
        ],
      ),
    );
    const sameRow = (layout: Layout) =>
      tileOf(layout, "the-big-living-room-at-the-front").y ===
      tileOf(layout, "the-kitchen-with-the-long-counter").y;

    for (let frame = 700; frame <= 1800; frame += 10) {
      if (sameRow(look(home, frame, false))) {
        expect(sameRow(look(home, frame)), `frame ${frame}`).toBe(true);
      }
    }
  });

  it("never squeezes a house of one room a storey below its room", () => {
    // No storey has rooms side by side to keep: the house beside the
    // column still keeps at least the width its own rooms need.
    const home = readHome(
      overviewOf(
        ["up", "down"],
        [
          { id: "bedroom-of-the-children", floor: "up", devices: 1 },
          { id: "kitchen", floor: "down", devices: 1 },
          { id: "garden", floor: null, outside: "area", devices: 1 },
        ],
      ),
    );

    for (let frame = 320; frame <= 1000; frame += 10) {
      const layout = look(home, frame);
      if (!layout.outside?.beside) {
        continue;
      }
      for (const id of ["bedroom-of-the-children", "kitchen"]) {
        const room = tileOf(layout, id);
        expect(room.width, `${id} at frame ${frame}`).toBeGreaterThanOrEqual(
          Math.max(LOOK_NARROWEST, minWidth(room.area)),
        );
      }
      expect(layout.width, `frame ${frame}`).toBeLessThanOrEqual(frame);
    }
  });

  it("never squeezes a room on no floor below its own width either", () => {
    // Not on a floor stands under the house as wide as the house: beside
    // the column, that is narrower, and a long name still has to fit.
    const workshop = "workshop-woodworking-and-winter-equipment-storage";
    const home = readHome(
      overviewOf(
        ["up", "down"],
        [
          { id: "bed", floor: "up", devices: 1 },
          { id: "hall", floor: "down", devices: 1 },
          { id: "garden", floor: null, outside: "area", devices: 1 },
          { id: workshop, floor: null, devices: 1 },
        ],
      ),
    );

    for (let frame = 640; frame <= 1400; frame += 10) {
      const layout = look(home, frame);
      if (!layout.outside?.beside) {
        continue;
      }
      const room = tileOf(layout, workshop);
      expect(room.width, `frame ${frame}`).toBeGreaterThanOrEqual(
        Math.max(LOOK_NARROWEST, minWidth(room.area)),
      );
    }
  });

  it("reads down on a phone: the house, Outside, Not on a floor, No room yet", () => {
    const home = readHome(terraceHome());
    const layout = look(home, 390);
    const wall = wallOf(layout);

    expect(layout.outside?.beside).toBe(false);
    const outsideHead = layout.outside!.head.y;
    const terrace = tileOf(layout, "terrace").y;
    const garden = tileOf(layout, "garden").y;
    const looseHead = layout.looseHead!.y;
    const shed = tileOf(layout, "shed").y;
    const corner = layout.corner!.y;
    expect(wall.ground).toBeLessThan(outsideHead);
    expect(outsideHead).toBeLessThan(layout.outside!.parts[0]!.caption!.y);
    expect(layout.outside!.parts[0]!.caption!.y).toBeLessThan(terrace);
    expect(terrace).toBeLessThan(garden);
    expect(garden).toBeLessThan(looseHead);
    expect(looseHead).toBeLessThan(shed);
    expect(shed).toBeLessThanOrEqual(corner);
  });

  it("takes a floor marked outside out of the house, its name over its areas", () => {
    const home = readHome(
      overviewOf(
        ["up", "down", "yard"],
        [
          { id: "bedroom", floor: "up" },
          { id: "kitchen", floor: "down" },
          { id: "lawn", floor: "yard" },
          { id: "pond", floor: "yard" },
        ],
        ["yard"],
      ),
    );
    const layout = look(home, 1100);

    expect(layout.rails.map((rail) => rail.floor.id)).toEqual(["up", "down"]);
    expect(layout.outside?.parts.map((part) => part.floor?.id)).toEqual([
      "yard",
    ]);
    expect(layout.outside?.parts[0]?.areas).toEqual(["lawn", "pond"]);
  });

  it("shows a floor marked outside with no areas, by its name, empty", () => {
    const home = readHome(
      overviewOf(
        ["up", "down", "yard"],
        [
          { id: "bedroom", floor: "up" },
          { id: "kitchen", floor: "down" },
        ],
        ["yard"],
      ),
    );
    const layout = look(home, 1100);

    const [yard] = layout.outside!.parts;
    expect(yard?.floor?.id).toBe("yard");
    expect(yard?.caption).toBeDefined();
    expect(yard?.empty).toBeDefined();
    expect(yard?.areas).toEqual([]);
    expect(layout.emptyFloors).toEqual([]);
  });

  it("says a storey has everything outside, not that it has no areas", () => {
    const home = readHome(
      overviewOf(
        ["up", "down"],
        [
          { id: "bedroom", floor: "up" },
          { id: "porch", floor: "down", outside: "area" },
        ],
      ),
    );
    const layout = look(home, 1100);

    expect(layout.nothingInside?.map((nothing) => nothing.floor?.id)).toEqual([
      "down",
    ]);
    expect(layout.emptyFloors).toEqual([]);
    expect(layout.rails.map((rail) => rail.floor.id)).toEqual(["up", "down"]);
  });

  it("keeps the house standing when everything is outside", () => {
    const home = readHome(
      overviewOf(["yard"], [{ id: "lawn", floor: "yard" }], ["yard"]),
    );
    const layout = look(home, 1100);

    expect(layout.rails).toEqual([]);
    expect(layout.nothingInside?.map((nothing) => nothing.floor)).toEqual([
      undefined,
    ]);
    expect(layout.lines.map((line) => line.kind)).toContain("roof");
    expect(layout.outside?.parts[0]?.areas).toEqual(["lawn"]);
  });

  it("does not say everything is outside when nothing went outside", () => {
    // The only floor is marked outside, but it has no areas: nothing left
    // the house, so the house does not say everything here is outside.
    const home = readHome(
      overviewOf(["yard"], [{ id: "shed", floor: null }], ["yard"]),
    );
    const layout = look(home, 1100);

    expect(layout.nothingInside ?? []).toEqual([]);
    expect(layout.outside?.parts[0]?.floor?.id).toBe("yard");
    expect(layout.outside?.parts[0]?.empty).toBeDefined();
  });

  it("on the page of a floor, stands its outside areas apart from its storey", () => {
    const home = homeOfFloor(readHome(terraceHome()), "down")!;
    const layout = look(home, 1100);
    const wall = wallOf(layout);

    // One storey is a low wall: the column does not fit beside it.
    expect(layout.outside?.beside).toBe(false);
    expect(layout.outside?.parts.map((part) => part.areas)).toEqual([
      ["terrace"],
    ]);
    expect(tileOf(layout, "terrace").y).toBeGreaterThan(wall.ground);
    expect(tileOf(layout, "kitchen").outside).toBe(false);
    expect(layout.looseHead).toBeUndefined();
  });

  it("on the page of a floor, names no floor over its outside areas", () => {
    const home = homeOfFloor(readHome(terraceHome()), "down")!;
    for (const frame of [390, 1100]) {
      const layout = look(home, frame, true, false);
      expect(layout.outside?.parts.map((part) => part.caption)).toEqual([
        undefined,
      ]);
    }
  });

  it("on a phone, packs what is outside like the rooms of the house", () => {
    const home = readHome(
      overviewOf(
        ["up", "down"],
        [
          { id: "bedroom", floor: "up" },
          { id: "kitchen", floor: "down" },
          { id: "store", floor: "down", devices: 0 },
          { id: "shed", floor: "down", outside: "area", devices: 0 },
          { id: "garage", floor: "down", outside: "area" },
        ],
      ),
    );
    const layout = look(home, 390);

    // Each as wide as its twin in the house: an empty one as narrow.
    expect(tileOf(layout, "shed").width).toBe(tileOf(layout, "store").width);
    expect(tileOf(layout, "shed").width).toBeLessThan(
      tileOf(layout, "kitchen").width,
    );
    expect(tileOf(layout, "garage").width).toBe(
      tileOf(layout, "kitchen").width,
    );
  });

  it("on the page of a tall floor, stands them beside its storey", () => {
    const home = homeOfFloor(
      readHome(
        overviewOf(
          ["down"],
          [
            ...Array.from({ length: 8 }, (_, index) => ({
              id: `room-${index}`,
              floor: "down",
            })),
            { id: "terrace", floor: "down", outside: "area" as const },
          ],
        ),
      ),
      "down",
    )!;
    const layout = look(home, 1100);

    expect(layout.outside?.beside).toBe(true);
    expect(tileOf(layout, "terrace").x).toBeGreaterThan(wallOf(layout).right);
  });

  it("without floors, puts what is outside beside the house, the rest in it", () => {
    const home = readHome(
      overviewOf(
        [],
        [
          { id: "kitchen", floor: null },
          { id: "garden", floor: null, outside: "area" },
        ],
      ),
    );
    const layout = look(home, 1100);

    expect(layout.outside?.parts.map((part) => part.areas)).toEqual([
      ["garden"],
    ]);
    expect(tileOf(layout, "kitchen").outside).toBe(false);
    expect(layout.looseHead).toBeUndefined();
  });
});

/** Rooms, the whole home, on a pane this wide. */
const roomsAt = async (overview: XrayOverview, width: number) => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(2000);
  const fake = homeAssistant();
  fake.state.xray = overview;
  const mounted = await mountPanel(fake.hass, "/xray");
  await flushPromises();
  return { ...mounted, fake };
};

describe("what is outside, as a screen reader hears it", () => {
  it.each([
    ["beside the house", 1100],
    ["under it, on a phone", 358],
  ])(
    "comes after the house, before Not on a floor and No room yet: %s",
    async (_, width) => {
      const { wrapper } = await roomsAt(terraceHome(), width);

      const group = wrapper.find('[data-xray-outside][role="group"]');
      expect(group.exists()).toBe(true);
      expect(group.attributes("aria-label")).toBe(
        "<component.spook.config_panel.xray.outside.label>",
      );
      expect(group.find("[data-xray-outside-head]").text()).toContain(
        "<component.spook.config_panel.xray.outside.text>",
      );
      expect(group.find('[data-xray-outside-floor="down"]').exists()).toBe(
        true,
      );

      const world = wrapper.find("[data-xray-world]").element;
      // A tile leads to its area: its link says which.
      const order = [
        ...world.querySelectorAll(
          "[data-xray-area], [data-xray-outside-head], [data-xray-loose], [data-xray-corner]",
        ),
      ].map((element) =>
        element.hasAttribute("data-xray-area")
          ? element.getAttribute("href")!.split("/").pop()!
          : element.hasAttribute("data-xray-outside-head")
            ? "outside"
            : element.hasAttribute("data-xray-loose")
              ? "loose"
              : "corner",
      );
      expect(order).toEqual([
        "loft",
        "bedroom",
        "bathroom",
        "kitchen",
        "living",
        "hall",
        "toilet",
        "outside",
        "terrace",
        "garden",
        "loose",
        "shed",
        "corner",
      ]);
    },
  );

  it.each([
    ["beside the house", 1100],
    ["under it, on a phone", 358],
  ])(
    "keeps the focus on a room another session marks outside, where it now stands: %s",
    async (_, width) => {
      const { wrapper, fake } = await roomsAt(terraceHome(), width);
      const hall = () =>
        [
          ...wrapper
            .find("[data-xray-world]")
            .element.querySelectorAll<HTMLElement>("[data-xray-area]"),
        ].find((tile) => tile.getAttribute("href")!.endsWith("/hall"))!;
      hall().focus();
      expect(document.activeElement).toBe(hall());

      // Marked outside somewhere else: the hall moves to Outside.
      const marked = terraceHome();
      marked.areas = marked.areas.map((area) =>
        area.id === "hall"
          ? { ...area, outside: true, outside_from: "area" }
          : area,
      );
      fake.state.xray = marked;
      fake.tickXray({ changed: ["areas"], areas: ["hall"] });
      await flushPromises();

      expect(hall().closest("[data-xray-outside]")).not.toBeNull();
      expect(document.activeElement).toBe(hall());
    },
  );

  it("draws no Outside where nothing is marked", async () => {
    const overview = terraceHome();
    overview.areas = overview.areas.map((area) => ({
      ...area,
      outside: false,
      outside_from: null,
    }));
    const { wrapper } = await roomsAt(overview, 1100);

    expect(wrapper.find("[data-xray-outside-head]").exists()).toBe(false);
  });
});

type State = ReturnType<typeof homeAssistant>["state"];

/**
 * The whole home through a lens, at this address, on a pane this wide, and
 * as high as a desktop's unless said.
 */
const lensAt = async (
  overview: XrayOverview,
  address: string,
  width: number,
  change: (state: State) => void = () => {},
  height = 2000,
) => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
    height,
  );
  const { hass, state } = homeAssistant();
  state.xray = overview;
  change(state);
  const mounted = await mountPanel(hass, address);
  await flushPromises();
  return mounted;
};

type Mounted = Awaited<ReturnType<typeof lensAt>>["wrapper"];

/** Something of each area drawn, by the area its tile leads to. */
const byArea = (wrapper: Mounted, what: (tile: Element) => boolean) =>
  Object.fromEntries(
    wrapper
      .findAll("[data-xray-world] [data-xray-area]")
      .map((tile) => [
        tile.attributes("href")!.split("?")[0]!.split("/").pop()!,
        what(tile.element),
      ]),
  );

/** Where each area is drawn: in the group of Outside, or else not. */
const drawnOutside = (wrapper: Mounted) =>
  byArea(wrapper, (tile) => tile.closest("[data-xray-outside]") !== null);

/** Energy set up, with a meter on each of these devices, and nothing else. */
const measures = (devices: string[]) => (state: State) => {
  state.xrayEnergy = {
    set_up: true,
    sources: [
      {
        type: "grid",
        name: null,
        power: null,
        power_flows: {},
        energy: { from_grid: "sensor.grid_import" },
        device: null,
        area: null,
      },
    ],
    meters: devices.map((id) => ({
      energy: `sensor.${id}_energy`,
      power: `sensor.${id}_power`,
      name: null,
      included_in: null,
      energy_only: false,
      minus_now: [],
      device: id,
      area: id.split("-")[0]!,
    })),
    sensors: [],
    devices: Object.fromEntries(
      devices.map((id) => [
        id,
        { its_power: [`sensor.${id}_power`], energy: [`sensor.${id}_energy`] },
      ]),
    ),
  } satisfies XrayEnergy;
  state.xrayAlwaysOn = { ...state.xrayAlwaysOn, set_up: true };
};

/**
 * Something measures in the kitchen, on the terrace marked outside and in
 * the shed on no floor. Nothing measures in the garden, nor anywhere else.
 */
const measuring = measures(["kitchen-0", "terrace-0", "shed-0"]);

/**
 * A sensor in the garden talks through the kitchen to the stick: a line
 * from what is outside into the house, for Connections to draw.
 */
const connected = (state: State) => {
  measuring(state);
  const link = (from: string, to: string, toHome: boolean) => ({
    from,
    to,
    from_node: from,
    to_node: to,
    protocol: "zigbee",
    source: "zha",
    entry_id: "zha-entry",
    uses: true,
    known_from: "route_table" as const,
    strength: "strong" as const,
    value: 200,
    unit: "lqi",
    heard_by: "to" as const,
    measured: { at: "2026-12-05T10:00:00Z", exact: true },
    to_home: toHome,
    sleeps: false,
    route_for: null,
  });
  state.xrayLinks = {
    links: [
      link("garden-0", "kitchen-0", false),
      link("kitchen-0", "stick", true),
    ],
    signals: [],
    sources: [
      {
        protocol: "zigbee",
        integration: "zha",
        entry_id: "zha-entry",
        title: "Zigbee",
        problem: null,
        listen_only: [],
      },
    ],
  };
};

const LENSES = [
  ["Problems", "/xray?view=picture&lens=problems", measuring],
  ["Energy, now", "/xray?view=picture&lens=energy", measuring],
  ["Energy, today", "/xray?view=picture&lens=energy&energy=today", measuring],
  ["Always on", "/xray?view=picture&lens=energy&energy=always_on", measuring],
  ["What uses it", "/xray?view=picture&lens=who_uses", measuring],
  ["Connections", "/xray?view=picture&lens=connections", connected],
] as const;

describe("what is marked outside, in the other lenses", () => {
  it.each(LENSES)(
    "stands apart from the house in %s, beside it or under it",
    async (_, address, change) => {
      for (const width of [1100, 358]) {
        const { wrapper } = await lensAt(terraceHome(), address, width, change);

        expect(wrapper.find("[data-xray-outside-head]").exists()).toBe(true);
        expect(drawnOutside(wrapper), `${width} wide`).toEqual({
          loft: false,
          bedroom: false,
          bathroom: false,
          kitchen: false,
          living: false,
          hall: false,
          toilet: false,
          terrace: true,
          garden: true,
          // On no floor, not marked: under the house, as ever.
          shed: false,
        });
        wrapper.unmount();
      }
    },
  );
});

/**
 * The selectors of X-ray's stylesheets that dash the border of a tile,
 * read as written: jsdom draws no CSS, but it can tell which a tile matches.
 */
const dashingSelectors = (() => {
  const source = (name: string) =>
    readFileSync(join(import.meta.dirname, "../src/assets", name), "utf8");
  const css = ["xray.css", "xray-energy.css"]
    .map(source)
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//gu, "");
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/gu)]
    .filter(([, , body]) => /border(-style)?:[^;]*\bdashed\b/u.test(body!))
    .flatMap(([, selectors]) => selectors!.split(","))
    .map((selector) => selector.trim())
    .filter((selector) => selector.includes(".xray-tile"));
})();

/** Which areas are drawn dashed, by the stylesheets and the tile's own marks. */
const dashed = (wrapper: Mounted) =>
  byArea(wrapper, (tile) =>
    dashingSelectors.some((selector) => tile.matches(selector)),
  );

describe("dashed, in each lens", () => {
  it("is found in the stylesheets at all", () => {
    expect(dashingSelectors).toContain(".xray-tile[data-nothing]");
  });

  it.each([
    ["Energy, now", "/xray?view=picture&lens=energy"],
    ["Always on", "/xray?view=picture&lens=energy&energy=always_on"],
  ])(
    "says only that nothing measures in %s, outside or on no floor alike",
    async (_, address) => {
      const { wrapper } = await lensAt(terraceHome(), address, 1100, measuring);

      expect(dashed(wrapper)).toMatchObject({
        kitchen: false,
        terrace: false,
        shed: false,
        garden: true,
        living: true,
      });
    },
  );

  it.each([
    ["Rooms", "/xray?view=picture"],
    ["Problems", "/xray?view=picture&lens=problems"],
    ["What uses it", "/xray?view=picture&lens=who_uses"],
  ])("still says outside in %s", async (_, address) => {
    const { wrapper } = await lensAt(terraceHome(), address, 1100, measuring);

    expect(dashed(wrapper)).toMatchObject({
      kitchen: false,
      terrace: true,
      garden: true,
      shed: true,
    });
  });
});

/** A repair on the yard itself, in none of its areas. */
const ON_YARD: XrayProblemRepair = {
  domain: "spook",
  issue_id: "floor_unknown_references_yard",
  spook: true,
  issue_domain: null,
  severity: "warning",
  translation_key: null,
  placeholders: {},
  created: "2026-12-07T07:00:00Z",
  placed_by: "owner",
  owner: { kind: "floor", id: "yard" },
  names: [],
  gone: ["light.gone"],
  gone_kinds: {},
  devices: [],
  areas: [],
  floors: ["yard"],
  link: "/config/repairs",
};

/** Upstairs, downstairs, and a yard marked outside with a lawn on it. */
const yardHome = (more: Room[] = []): XrayOverview =>
  overviewOf(
    ["up", "down", "yard"],
    [
      { id: "bedroom", floor: "up" },
      { id: "bathroom", floor: "up" },
      { id: "kitchen", floor: "down" },
      { id: "living", floor: "down" },
      { id: "lawn", floor: "yard" },
      ...more,
    ],
    ["yard"],
  );

/** Problems with one repair on the yard itself. */
const repairOnYard = (state: State) => {
  state.xrayProblems = problemsAnswer({
    counts: { devices: 0, unreachable: 0, low: 0, repairs: 1, not_in_house: 0 },
    repairs: { "spook.floor_unknown_references_yard": ON_YARD },
  });
};

describe("a repair on a floor marked outside, in Problems", () => {
  it("keeps the floor's name over its areas on its own page, to carry the note", async () => {
    const { wrapper } = await lensAt(
      yardHome(),
      "/xray/floor/yard?view=picture&lens=problems",
      1100,
      repairOnYard,
    );

    const caption = wrapper.find(
      "[data-xray-outside] [data-xray-outside-floor=yard]",
    );
    expect(caption.find("[data-xray-rail-note]").text()).toBe(
      '<component.spook.config_panel.xray.look.floor_repairs {"count":1}>',
    );
  });

  it("keeps its room under a filter that hides it: nothing moves", async () => {
    // A battery running low in the kitchen too: the filter has something.
    const { wrapper, router } = await lensAt(
      yardHome(),
      "/xray?view=picture&lens=problems",
      1100,
      (state) => {
        repairOnYard(state);
        state.xrayProblems = {
          ...state.xrayProblems,
          counts: { ...state.xrayProblems.counts, devices: 1, low: 1 },
          devices: {
            "kitchen-0": {
              name: "Kitchen sensor",
              area: "kitchen",
              mark: "low",
              unreachable: null,
              low: {
                entity_id: "sensor.kitchen_battery",
                level: 8,
                said_by: "level",
              },
              on_battery: true,
              repairs: [],
            },
          },
        };
      },
    );
    const placed = () => {
      const lawn = wrapper
        .findAll("[data-xray-outside] [data-xray-area]")
        .find((tile) =>
          tile.attributes("href")!.split("?")[0]!.endsWith("/lawn"),
        )!;
      const style = (lawn.element as HTMLElement).style;
      const note = wrapper.find(
        "[data-xray-outside] [data-xray-outside-floor=yard] [data-xray-rail-note]",
      );
      return { top: style.top, left: style.left, note: note.exists() };
    };
    const all = placed();

    await router.push("/xray?view=picture&lens=problems&filter=low");
    await flushPromises();
    expect(router.currentRoute.value.query.filter).toBe("low");
    const low = placed();

    expect(all.note).toBe(true);
    // The filter hides the note, never the room it had.
    expect(low.note).toBe(false);
    expect(low).toMatchObject({ top: all.top, left: all.left });
  });

  it.each([
    ["beside the house", 1100],
    ["under it, on a phone", 358],
  ])(
    "stands under the floor's name over Outside, as beside a floor in the house: %s",
    async (_, width) => {
      const { wrapper } = await lensAt(
        // A porch marked outside downstairs: its floor named over it too.
        yardHome([{ id: "porch", floor: "down", outside: "area" }]),
        "/xray?view=picture&lens=problems",
        width,
        (state) => {
          state.xrayProblems = problemsAnswer({
            counts: {
              devices: 0,
              unreachable: 0,
              low: 0,
              repairs: 1,
              not_in_house: 0,
            },
            repairs: {
              "spook.floor_unknown_references_yard": ON_YARD,
              // One on a floor in the house too: its rail is the measure.
              "spook.floor_unknown_references_down": {
                ...ON_YARD,
                issue_id: "floor_unknown_references_down",
                owner: { kind: "floor", id: "down" },
                floors: ["down"],
              },
            },
          });
        },
      );

      const caption = wrapper.find(
        "[data-xray-outside] [data-xray-outside-floor=yard]",
      );
      const note = caption.find("[data-xray-rail-note]");
      expect(note.text()).toBe(
        '<component.spook.config_panel.xray.look.floor_repairs {"count":1}>',
      );
      // The same note as beside a floor in the house: its icon and all.
      const rail = wrapper.find(
        "[data-xray-floor-link=down] [data-xray-rail-note]",
      );
      expect(note.html()).toBe(rail.html());
      // Downstairs has its rail: its name outside says it once is enough.
      const porch = wrapper.find(
        "[data-xray-outside] [data-xray-outside-floor=down]",
      );
      expect(porch.exists()).toBe(true);
      expect(porch.find("[data-xray-rail-note]").exists()).toBe(false);
    },
  );
});

/** The yard marked outside has no areas yet, and a place names the yard. */
const emptyYard = (state: State) => {
  state.xray = overviewOf(
    ["up", "yard"],
    [{ id: "bedroom", floor: "up" }],
    ["yard"],
  );
  state.xrayUsageCounts = {
    ...state.xrayUsageCounts,
    floors: { yard: { direct: 1, through: 0, kinds: { automation: 1 } } },
    places: 1,
    kinds: { automation: 1 },
  };
};

describe("the page of a floor marked outside, with no areas", () => {
  it("draws no storey without a name: the house has nothing in it", () => {
    const overview = overviewOf(
      ["up", "yard"],
      [{ id: "bedroom", floor: "up" }],
      ["yard"],
    );
    const yard = homeOfFloor(readHome(overview), "yard")!;
    const nothing = homeOfFloor(
      readHome(overviewOf(["up", "yard"], [{ id: "bedroom", floor: "up" }])),
      "yard",
    )!;

    for (const frame of [390, 1100]) {
      const layout = look(yard, frame, true, false);
      const wall = wallOf(layout);
      // An empty floor in the house is one storey: its wall as high.
      const empty = look(nothing, frame, true, false);

      expect(layout.emptyFloors).toEqual([]);
      expect(layout.nothingInside ?? []).toEqual([]);
      expect(layout.rails).toEqual([]);
      expect(wall.ground).toBeLessThan(wallOf(empty).ground);
      // Under Outside: its name, and that it has no areas yet.
      const [part] = layout.outside!.parts;
      expect(part?.floor?.id).toBe("yard");
      expect(part?.caption).toBeDefined();
      expect(part?.empty).toBeDefined();
      expect(part!.caption!.y).toBeGreaterThan(wall.ground);
    }
  });

  it("in What uses it, says so under Outside, and keeps what uses the floor beside it", async () => {
    const { wrapper } = await lensAt(
      xrayOverview(),
      "/xray/floor/yard?view=picture&lens=who_uses",
      1100,
      emptyYard,
    );

    expect(wrapper.find("[data-xray-floor-empty]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-nothing-inside]").exists()).toBe(false);
    const outside = wrapper.find("[data-xray-outside]");
    expect(outside.find("[data-xray-outside-floor=yard]").text()).toBe("yard");
    expect(outside.text()).toContain(
      "<component.spook.config_panel.xray.empty_floor>",
    );
    // What uses the floor itself, beside it, as on any floor's page.
    expect(wrapper.find("[data-xray-uses-title]").text()).toBe("yard");
    expect(wrapper.find("[data-xray-uses-floor-places]").text()).toBe(
      '<component.spook.config_panel.xray.uses.floor.places {"count":1}>',
    );
    expect(
      wrapper
        .findAll("[data-xray-uses-kind]")
        .map((kind) => kind.attributes("data-xray-uses-kind")),
    ).toEqual(["automation"]);
  });

  it.each([
    ["Rooms", "/xray/floor/yard?view=picture"],
    ["Problems", "/xray/floor/yard?view=picture&lens=problems"],
    ["Energy", "/xray/floor/yard?view=picture&lens=energy"],
    ["Always on", "/xray/floor/yard?view=picture&lens=energy&energy=always_on"],
  ])(
    "in %s, says the floor has no areas yet, as before",
    async (_, address) => {
      const { wrapper } = await lensAt(
        xrayOverview(),
        address,
        1100,
        emptyYard,
      );

      expect(wrapper.find("[data-xray-floor-empty]").exists()).toBe(true);
      expect(wrapper.find("[data-xray-world]").exists()).toBe(false);
    },
  );
});

describe("the name of a floor marked outside", () => {
  it("gets the room for a note under it, never running into its areas", () => {
    const home = readHome(
      yardHome([{ id: "porch", floor: "down", outside: "area" }]),
    );
    const captionOf = (layout: Layout, floor: string) =>
      layout.outside!.parts.find((part) => part.floor?.id === floor)!.caption!;
    for (const frame of [390, 1100, 1600]) {
      const plain = look(home, frame);
      const layout = layoutLook(
        home,
        SQUARES,
        frame,
        hasDevices,
        () => undefined,
        { outsideBeside: true, floorNote: () => true },
      );
      const yard = captionOf(layout, "yard");
      const where = `frame ${frame}`;

      expect(yard.height, where).toBeGreaterThan(
        captionOf(plain, "yard").height,
      );
      expect(tileOf(layout, "lawn").y, where).toBeGreaterThanOrEqual(
        yard.y + yard.height,
      );
      // Downstairs has its note on its rail: its name outside stays plain.
      expect(captionOf(layout, "down").height, where).toBe(
        captionOf(plain, "down").height,
      );
    }
  });

  it("on its own page, is named only with a note to carry", () => {
    const home = homeOfFloor(readHome(yardHome()), "yard")!;
    for (const frame of [390, 1100]) {
      const plain = look(home, frame, true, false);
      const noted = layoutLook(
        home,
        SQUARES,
        frame,
        hasDevices,
        () => undefined,
        { outsideBeside: true, outsideCaptions: false, floorNote: () => true },
      );

      expect(plain.rails).toEqual([]);
      expect(
        plain.outside?.parts[0]?.caption,
        `frame ${frame}`,
      ).toBeUndefined();
      expect(noted.outside?.parts[0]?.caption, `frame ${frame}`).toBeDefined();
    }
  });

  it("names no floor over its areas on the page of Rooms", async () => {
    const { wrapper } = await lensAt(
      yardHome(),
      "/xray/floor/yard?view=picture",
      1100,
    );

    expect(drawnOutside(wrapper)).toEqual({ lawn: true });
    expect(wrapper.find("[data-xray-outside-floor]").exists()).toBe(false);
  });
});

describe("the column of Outside, at rest", () => {
  it("is never cut off in Problems: nothing more to the right", async () => {
    let besideSeen = 0;
    for (let width = 900; width <= 1600; width += 100) {
      const { wrapper } = await lensAt(
        terraceHome(),
        "/xray?view=picture&lens=problems",
        width,
      );
      // Under the house, it is as wide as the house: only beside it counts.
      if (wrapper.find("[data-xray-outside][data-beside]").exists()) {
        besideSeen++;
        expect(
          wrapper.find("[data-xray-picture-more-right]").exists(),
          `${width} wide`,
        ).toBe(false);
      }
      wrapper.unmount();
    }

    expect(besideSeen).toBeGreaterThan(0);
  });
});

describe("the tag Outside, in the list of each lens", () => {
  // A porch marked outside downstairs, the lawn on the yard marked outside.
  const home = () =>
    yardHome([{ id: "porch", floor: "down", outside: "area" }]);
  const tagged = (wrapper: Mounted, selector: string) =>
    wrapper.find(`${selector} [data-xray-list-outside]`).exists();

  it("stands beside an area and a floor marked outside in Problems", async () => {
    const unreachable = (area: string) => ({
      name: `${area}-0`,
      area,
      mark: "unreachable" as const,
      unreachable: { at: "2026-12-07T07:20:00Z", exact: true },
      low: null,
      on_battery: false,
      repairs: [],
    });
    const { wrapper } = await lensAt(
      home(),
      "/xray?view=list&lens=problems",
      1100,
      (state) => {
        state.xrayProblems = problemsAnswer({
          counts: {
            devices: 3,
            unreachable: 3,
            low: 0,
            repairs: 0,
            not_in_house: 0,
          },
          places: [
            ["kitchen", "down"],
            ["porch", "down"],
            ["lawn", "yard"],
          ].map(([area, floor]) => ({
            area: area!,
            floor: floor!,
            devices: [`${area}-0`],
            fine: 2,
            total: 3,
            repairs: [],
          })),
          devices: Object.fromEntries(
            ["kitchen", "porch", "lawn"].map((area) => [
              `${area}-0`,
              unreachable(area),
            ]),
          ),
        });
      },
    );

    expect(tagged(wrapper, "[data-xray-look-list-floor=yard] h2")).toBe(true);
    expect(tagged(wrapper, "[data-xray-look-list-floor=down] h2")).toBe(false);
    expect(tagged(wrapper, "[data-xray-look-list-room=porch]")).toBe(true);
    expect(tagged(wrapper, "[data-xray-look-list-room=lawn]")).toBe(true);
    expect(tagged(wrapper, "[data-xray-look-list-room=kitchen]")).toBe(false);
  });

  it("stands beside an area marked outside in Energy", async () => {
    const { wrapper } = await lensAt(
      home(),
      "/xray?view=list&lens=energy",
      1100,
      measures(["kitchen-0", "porch-0", "lawn-0"]),
    );

    expect(tagged(wrapper, "[data-xray-energy-row=porch]")).toBe(true);
    expect(tagged(wrapper, "[data-xray-energy-row=lawn]")).toBe(true);
    expect(tagged(wrapper, "[data-xray-energy-row=kitchen]")).toBe(false);
  });

  it("stands beside an area marked outside in Always on, and is heard", async () => {
    const { wrapper } = await lensAt(
      home(),
      "/xray?view=list&lens=energy&energy=always_on",
      1100,
      (state) => {
        measures(["kitchen-0", "porch-0"])(state);
        state.xrayAlwaysOn = {
          ...state.xrayAlwaysOn,
          statistics: true,
          rooms: ["kitchen", "porch"].map((area) => ({
            area,
            part_missing: false,
            watts: 5,
            kwh_a_day: 0.12,
            lows: [],
            reason: null,
            from: null,
          })),
        };
      },
    );
    const row = (area: string) =>
      wrapper.find(`[data-xray-always-on-row=${area}]`);

    expect(row("porch").find("[data-xray-list-outside]").exists()).toBe(true);
    expect(row("kitchen").find("[data-xray-list-outside]").exists()).toBe(
      false,
    );
    // The row is heard by its label: the tag is in it.
    expect(row("porch").find("a").attributes("aria-label")).toMatch(
      /^porch\. <component\.spook\.config_panel\.xray\.outside\.title>\. /u,
    );
    expect(row("kitchen").find("a").attributes("aria-label")).not.toContain(
      "xray.outside.title",
    );
  });

  it("stands beside an area and a floor marked outside in What uses it", async () => {
    const { wrapper } = await lensAt(
      home(),
      "/xray?view=list&lens=who_uses",
      1100,
    );
    const heading = (floor: string) =>
      wrapper
        .findAll("[data-xray-uses-list] h2")
        .find((each) => each.text().startsWith(floor))!;

    expect(heading("yard").find("[data-xray-list-outside]").exists()).toBe(
      true,
    );
    expect(heading("down").find("[data-xray-list-outside]").exists()).toBe(
      false,
    );
    expect(tagged(wrapper, "[data-xray-uses-row=porch]")).toBe(true);
    expect(tagged(wrapper, "[data-xray-uses-row=lawn]")).toBe(true);
    expect(tagged(wrapper, "[data-xray-uses-row=kitchen]")).toBe(false);
  });
});

describe("a tall column of Outside, on a wide screen", () => {
  // Four yards one under the other are taller than four storeys.
  const home = () =>
    readHome(
      overviewOf(
        ["attic", "up", "down", "cellar"],
        [
          { id: "loft", floor: "attic" },
          { id: "bedroom", floor: "up" },
          { id: "bathroom", floor: "up" },
          { id: "kitchen", floor: "down" },
          { id: "living", floor: "down" },
          { id: "storage", floor: "cellar" },
          ...Array.from({ length: 4 }, (_, index) => ({
            id: `yard-${index}`,
            floor: null,
            outside: "area" as const,
          })),
        ],
      ),
    );
  const yards = (layout: Layout) =>
    layout.tiles.filter((tile) => tile.area.id.startsWith("yard"));

  it("stands two areas wide beside the house, when that fits", () => {
    const layout = look(home(), 1600);
    const wall = wallOf(layout);

    expect(layout.outside?.beside).toBe(true);
    expect(new Set(yards(layout).map((tile) => tile.x)).size).toBe(2);
    for (const yard of yards(layout)) {
      expect(yard.x).toBeGreaterThan(wall.right);
      expect(yard.y + yard.height).toBeLessThanOrEqual(wall.ground);
      expect(yard.x + yard.width).toBeLessThanOrEqual(layout.width);
    }
    // Read across, then down: the first two side by side.
    const [first, second] = yards(layout);
    expect(second!.y).toBe(first!.y);
    expect(second!.x).toBeGreaterThan(first!.x);
    expect(layout.outside!.head.width).toBeCloseTo(
      second!.x + second!.width - first!.x,
    );
  });

  it("is never taller than the same home with Outside under the house", () => {
    // The home of Problems at a desktop, names and things as they are: a
    // repair on the dressing room outside makes its tile, and so the column,
    // as wide as a look. Two of those beside the house squeeze the storeys
    // into more rows than all of Outside takes under it.
    const room = (
      id: string,
      floor: string,
      devices: number,
      outside?: "area",
    ): Room => ({ id, floor, devices, ...(outside ? { outside } : {}) });
    const home = readHome(
      overviewOf(
        ["attic", "upstairs", "downstairs", "outside", "cellar"],
        [
          room("Attic", "attic", 2),
          room("Landing", "upstairs", 7),
          room("Bedroom Flynn", "upstairs", 1),
          room("Bathroom", "upstairs", 3),
          room("Dressing room", "upstairs", 0, "area"),
          room("Office", "upstairs", 15),
          room("Bedroom master", "upstairs", 7),
          room("Bedroom Lilly", "upstairs", 3),
          room("Living room", "downstairs", 18),
          room("Kitchen", "downstairs", 30),
          room("Hall", "downstairs", 5),
          room("Toilet", "downstairs", 3),
          room("Boiler room", "downstairs", 10),
          room("Pantry", "downstairs", 16),
          room("Garage", "downstairs", 4, "area"),
          room("Utility closet", "downstairs", 6),
          room("Driveway", "outside", 6),
          room("Front yard", "outside", 4),
          room("Back yard", "outside", 37),
          room("Lounge", "outside", 17),
        ],
        ["outside"],
      ),
    );
    const wantsALook = (area: DrawnArea) => area.id === "Dressing room";
    // As tall as Problems draws them: All fine, or one repair.
    const sizes: Sizes = {
      tile: (area) => (wantsALook(area) ? 135 : 88),
      corner: cornerHeight,
    };
    const at = (frame: number, outsideUnder = false) =>
      layoutLook(home, sizes, frame, wantsALook, () => undefined, {
        outsideBeside: true,
        outsideCaptions: true,
        outsideUnder,
      });

    // A pane of 1100: two wide would be taller, so the rows win.
    expect(at(1100).outside?.beside).toBe(false);
    expect(at(1100).height).toBe(at(1100, true).height);

    let twoWide = 0;
    for (let frame = 700; frame <= 2400; frame += 10) {
      const layout = at(frame);
      const outsideXs = new Set(
        layout.tiles.filter((tile) => tile.outside).map((tile) => tile.x),
      );
      if (layout.outside?.beside && outsideXs.size > 1) {
        twoWide++;
      }

      expect(layout.height, `a frame ${frame} wide`).toBeLessThanOrEqual(
        at(frame, true).height,
      );
    }
    // Wider, two wide keeps the house and stands beside it after all.
    expect(twoWide).toBeGreaterThan(0);
  });

  it("stays one area wide when that fits", () => {
    const layout = look(readHome(terraceHome()), 1100);

    expect(layout.outside?.beside).toBe(true);
    const xs = layout.tiles
      .filter((tile) =>
        layout.outside!.parts.some((part) => part.areas.includes(tile.area.id)),
      )
      .map((tile) => tile.x);
    expect(new Set(xs).size).toBe(1);
  });
});

describe("the head of Outside, at the cut", () => {
  /** Where a drawn box is on the screen, from its style and the picture's. */
  const onScreen = (wrapper: Mounted, element: Element) => {
    const world = (wrapper.find("[data-xray-world]").element as HTMLElement)
      .style.transform;
    const [, y, scale] = world
      .match(/translate\([-\d.]+px, ([-\d.]+)px\) scale\(([\d.]+)\)/u)!
      .map(Number);
    const style = (element as HTMLElement).style;
    const top = Number.parseFloat(style.top);
    return {
      top: y! + top * scale!,
      bottom: y! + (top + Number.parseFloat(style.height)) * scale!,
    };
  };

  // Beside the house, the head stands level with the rooms: a cut under
  // one of them can go through it. Four storeys, and a terrace beside them.
  const tall = () =>
    overviewOf(
      ["attic", "up", "down", "cellar"],
      [
        { id: "loft", floor: "attic" },
        { id: "bedroom", floor: "up" },
        { id: "kitchen", floor: "down" },
        { id: "storage", floor: "cellar" },
        { id: "terrace", floor: "down", outside: "area" },
      ],
    );

  /** The cut of a lens in a pane this high, and whether it fades out. */
  const cutOf = (wrapper: Mounted) => {
    const cut = wrapper.find("[data-xray-cut]").element as HTMLElement;
    return {
      at: Number.parseFloat(cut.style.height),
      fades: cut.dataset.runsOn !== undefined,
    };
  };

  it("cuts under whole rooms and a whole head, or not at all, and More below counts only rooms", async () => {
    let cutAboveTheHead = 0;
    let notCut = 0;
    for (let height = 360; height <= 800; height += 20) {
      const { wrapper } = await lensAt(tall(), "/xray", 1100, () => {}, height);
      const { at: cut, fades } = cutOf(wrapper);
      const where = `a pane ${height} high, cut at ${cut}`;
      const head = onScreen(
        wrapper,
        wrapper.find("[data-xray-outside-head]").element,
      );
      const captions = wrapper
        .findAll("[data-xray-outside-floor]")
        .map((caption) => onScreen(wrapper, caption.element));
      const rooms = wrapper
        .findAll("[data-xray-area], [data-xray-corner]")
        .map((room) => onScreen(wrapper, room.element));

      expect(wrapper.find("[data-xray-outside][data-beside]").exists()).toBe(
        true,
      );
      expect(captions.length).toBeGreaterThan(0);
      // Whatever it goes through fades out, and only all the room there is
      // goes through anything.
      const through = [head, ...captions, ...rooms].some(
        (drawn) => drawn.top < cut - 0.5 && drawn.bottom > cut + 0.5,
      );
      expect(fades, where).toBe(through);
      if (through) {
        expect(cut, where).toBe(height);
        notCut++;
      } else if (cut < height && cut <= head.top + 0.5) {
        cutAboveTheHead++;
      }

      const below = rooms.filter((room) => room.bottom > cut + 0.5);
      const more = wrapper.find("[data-xray-picture-more-below]");
      expect(more.exists() ? more.text() : "", where).toBe(
        below.length > 0
          ? `<component.spook.config_panel.xray.look.more_below {"count":${below.length}}>`
          : "",
      );
      wrapper.unmount();
    }

    // The sweep has to reach both to prove anything.
    expect(cutAboveTheHead).toBeGreaterThan(0);
    expect(notCut).toBeGreaterThan(0);
  }, 30_000);

  // Five floors, two rooms a row, and what is outside in a column beside
  // them that lines up with no row: the only clean cut is halfway down.
  const manyRooms = () =>
    overviewOf(
      ["attic", "up", "down", "cellar", "yard"],
      [
        { id: "attic room", floor: "attic", devices: 2 },
        ...[7, 1, 3, 0, 15, 7, 3].map((devices, index) => ({
          id: `up ${index}`,
          floor: "up",
          devices,
        })),
        ...[18, 30, 5, 3, 10, 16, 4, 6].map((devices, index) => ({
          id: `down ${index}`,
          floor: "down",
          devices,
        })),
        ...[2, 4, 6, 3].map((devices, index) => ({
          id: `cellar ${index}`,
          floor: "cellar",
          devices,
        })),
        ...[6, 4, 37, 17, 3, 2].map((devices, index) => ({
          id: `yard ${index}`,
          floor: "yard",
          devices,
        })),
      ],
      ["yard"],
    );

  it.each([
    ["Rooms", "/xray?view=picture"],
    ["What uses it", "/xray?view=picture&lens=who_uses"],
    ["Problems", "/xray?view=picture&lens=problems"],
    ["Energy", "/xray?view=picture&lens=energy"],
    ["Always on", "/xray?view=picture&lens=energy&energy=always_on"],
  ])(
    "never leaves more than about a row of rooms empty in %s",
    async (_lens, address) => {
      for (let height = 700; height <= 1300; height += 60) {
        const { wrapper } = await lensAt(
          manyRooms(),
          address,
          1143,
          measuring,
          height,
        );

        expect(
          height - cutOf(wrapper).at,
          `a pane ${height} high`,
        ).toBeLessThanOrEqual(160);
        wrapper.unmount();
      }
    },
    30_000,
  );
});

describe("what is marked outside, on the page of an automation or script", () => {
  const saysNothing = () => undefined;
  const placeLayout = (home: Home, outsideUnder = false): Layout =>
    layoutHome(home, saysNothing, SQUARES, {
      outsideBeside: true,
      outsideUnder,
    });

  // Four storeys, a terrace marked outside downstairs, a garden marked
  // outside and a shed on no floor. The house is taller than its column.
  const tallOverview = () =>
    overviewOf(
      ["attic", "up", "down", "cellar"],
      [
        { id: "loft", floor: "attic" },
        { id: "bedroom", floor: "up" },
        { id: "kitchen", floor: "down" },
        { id: "living", floor: "down" },
        { id: "terrace", floor: "down", outside: "area" },
        { id: "storage", floor: "cellar" },
        { id: "garden", floor: null, outside: "area" },
        { id: "shed", floor: null },
      ],
    );
  const tallHome = () => readHome(tallOverview());

  /** Where the card of a roof ends: its rounded bottom. */
  const cardBottom = (layout: Layout) => {
    const card = layout.lines.find((line) => line.kind === "card")!;
    return Number(card.d.match(/V([\d.]+)Q/)![1]) + 18;
  };

  it("stays in its storey for a page that does not ask for it", () => {
    const layout = layoutHome(tallHome(), saysNothing);

    expect(layout.outside).toBeUndefined();
    expect(layout.nothingInside).toBeUndefined();
    expect(tileOf(layout, "terrace").outside).toBe(false);
  });

  it("draws a home with nothing marked outside as it did", () => {
    const overview = terraceHome();
    overview.areas = overview.areas.map((area) => ({
      ...area,
      outside: false,
      outside_from: null,
    }));
    const home = readHome(overview);
    const before = layoutHome(home, saysNothing);
    const after = placeLayout(home);

    expect(after.outside).toBeUndefined();
    expect(after.tiles).toEqual(before.tiles);
    expect(after.lines).toEqual(before.lines);
    expect(after.looseHead).toEqual(before.looseHead);
    expect([after.width, after.height]).toEqual([before.width, before.height]);
  });

  it("stands in a column beside the house, on the same ground", () => {
    const layout = placeLayout(tallHome());
    const wall = wallOf(layout);
    const eaves = Number(
      layout.lines
        .find((line) => line.kind === "wall")!
        .d.match(/M[\d.]+ ([\d.]+)/)![1],
    );

    expect(layout.outside?.beside).toBe(true);
    expect(layout.outside!.head.y).toBeGreaterThanOrEqual(eaves);
    for (const id of ["terrace", "garden"]) {
      const tile = tileOf(layout, id);
      expect(tile.outside, id).toBe(true);
      expect(tile.x, id).toBeGreaterThan(wall.right);
      expect(tile.y + tile.height, id).toBeLessThanOrEqual(wall.ground);
      expect(tile.x + tile.width, id).toBeLessThanOrEqual(layout.width);
    }
    // Its floor first, its name over it, then the areas on no floor.
    expect(layout.outside?.parts.map((part) => part.floor?.id)).toEqual([
      "down",
      undefined,
    ]);
    expect(layout.outside?.parts[0]?.caption).toBeDefined();
    expect(layout.outside?.parts[1]?.caption).toBeUndefined();
    // Clear of No room yet, which hangs over it in the same column.
    expect(layout.outside!.head.y).toBeGreaterThan(
      layout.corner!.y + layout.corner!.height,
    );
    // The shed is not marked: under the house, on no floor.
    expect(tileOf(layout, "shed").y).toBeGreaterThan(wall.ground);
    expect(layout.rails.map((rail) => rail.floor.id)).toEqual([
      "attic",
      "up",
      "down",
      "cellar",
    ]);
  });

  it("goes under the house, before Not on a floor, when the column is taller than the wall", () => {
    const layout = placeLayout(
      readHome(
        overviewOf(
          ["up", "down"],
          [
            { id: "bedroom", floor: "up" },
            { id: "kitchen", floor: "down" },
            ...Array.from({ length: 6 }, (_, index) => ({
              id: `yard-${index}`,
              floor: "down",
              outside: "area" as const,
            })),
            { id: "shed", floor: null },
          ],
        ),
      ),
    );
    const wall = wallOf(layout);

    expect(layout.outside?.beside).toBe(false);
    expect(layout.outside!.head.y).toBeGreaterThan(wall.ground);
    let lowest = 0;
    for (let index = 0; index < 6; index++) {
      const yard = tileOf(layout, `yard-${index}`);
      expect(yard.y).toBeGreaterThan(layout.outside!.head.y);
      expect(yard.x + yard.width).toBeLessThanOrEqual(wall.right);
      lowest = Math.max(lowest, yard.y + yard.height);
    }
    expect(layout.looseHead!.y).toBeGreaterThan(lowest);
    expect(tileOf(layout, "shed").y).toBeGreaterThan(lowest);
  });

  it("takes a floor marked outside out of the house, its name over its areas", () => {
    const layout = placeLayout(
      readHome(
        overviewOf(
          ["up", "down", "yard"],
          [
            { id: "bedroom", floor: "up" },
            { id: "kitchen", floor: "down" },
            { id: "lawn", floor: "yard" },
            { id: "pond", floor: "yard" },
          ],
          ["yard"],
        ),
      ),
    );

    expect(layout.rails.map((rail) => rail.floor.id)).toEqual(["up", "down"]);
    expect(layout.outside?.parts.map((part) => part.floor?.id)).toEqual([
      "yard",
    ]);
    expect(layout.outside?.parts[0]?.caption).toBeDefined();
    expect(layout.outside?.parts[0]?.areas).toEqual(["lawn", "pond"]);
  });

  it("says a storey has everything outside, not that it has no areas", () => {
    const layout = placeLayout(
      readHome(
        overviewOf(
          ["up", "down"],
          [
            { id: "bedroom", floor: "up" },
            { id: "terrace", floor: "down", outside: "area" },
          ],
        ),
      ),
    );

    expect(layout.nothingInside?.map((box) => box.floor?.id)).toEqual(["down"]);
    expect(layout.emptyFloors).toEqual([]);
  });

  it("goes under the roof of one floor as rows, never beside it", () => {
    const layout = placeLayout(
      readHome(
        overviewOf(
          ["home"],
          [
            { id: "kitchen", floor: "home" },
            { id: "living", floor: "home" },
            { id: "terrace", floor: "home", outside: "area" },
            { id: "garden", floor: null, outside: "area" },
            { id: "shed", floor: null },
          ],
        ),
      ),
    );
    const bottom = cardBottom(layout);

    expect(layout.shape).toBe("roof");
    expect(layout.outside?.beside).toBe(false);
    expect(layout.outside!.head.y).toBeGreaterThan(bottom);
    for (const id of ["terrace", "garden"]) {
      const tile = tileOf(layout, id);
      expect(tile.outside, id).toBe(true);
      expect(tile.y, id).toBeGreaterThan(layout.outside!.head.y);
    }
    expect(tileOf(layout, "kitchen").y).toBeLessThan(bottom);
    // Not on a floor after it.
    expect(layout.looseHead!.y).toBeGreaterThan(
      tileOf(layout, "terrace").y + tileOf(layout, "terrace").height,
    );
  });

  it("goes under a roof without floors too, after the words of the roof", () => {
    const layout = placeLayout(
      readHome(
        overviewOf(
          [],
          [
            { id: "kitchen", floor: null },
            { id: "garden", floor: null, outside: "area" },
          ],
        ),
      ),
    );

    expect(layout.outside?.beside).toBe(false);
    expect(layout.outside?.parts.map((part) => part.areas)).toEqual([
      ["garden"],
    ]);
    expect(tileOf(layout, "kitchen").outside).toBe(false);
    expect(layout.outside!.head.y).toBeGreaterThan(
      layout.noFloors!.y + layout.noFloors!.height,
    );
  });

  /**
   * The page of Goodnight, an automation that changes the kitchen lamp and
   * the terrace lights, in the tall home or another.
   */
  const placeAt = async (
    width: number,
    overview: XrayOverview = tallOverview(),
  ) => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
      width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
      2000,
    );
    const fake = homeAssistant();
    fake.state.xray = overview;
    const reach: XrayReach = {
      place: {
        kind: "automation",
        id: "automation.goodnight",
        name: "Goodnight",
        edit_url: "/config/automation/edit/1700",
        off: null,
        blueprint: null,
        unsure: [],
      },
      entities: [],
      devices: {
        "kitchen-0": { how: ["device"], roles: ["does"], hubs: [] },
        "terrace-0": { how: ["device"], roles: ["does"], hubs: [] },
      },
      ways: [],
      calls: [],
      gone_named: [],
      hubs: {},
      not_read: {
        unsure: [],
        disabled: {},
        dashboards_not_loaded: [],
        dashboards_drawn_by_home_assistant: [],
        devices_read_in: [],
        yaml_template_entities_read_for: [],
      },
    };
    const faked = fake.callWS.getMockImplementation()!;
    fake.callWS.mockImplementation((async (
      message: Record<string, unknown>,
    ) => {
      if (message.type === "spook/xray/reach") {
        return structuredClone(reach);
      }
      return faked(message);
    }) as typeof faked);
    const mounted = await mountPanel(
      fake.hass,
      "/xray/place/automation.goodnight?view=picture&lens=who_uses",
    );
    await flushPromises();
    return mounted;
  };

  it("stands apart, still lit where it reaches, read after the house", async () => {
    const { wrapper } = await placeAt(1400);

    const group = wrapper.find('[data-xray-outside][role="group"]');
    expect(group.exists()).toBe(true);
    expect(group.attributes("aria-label")).toBe(
      "<component.spook.config_panel.xray.outside.label>",
    );
    expect(group.find('[data-xray-outside-floor="down"]').exists()).toBe(true);
    // What it reaches outside is lit like any room, the rest faded.
    const terrace = group.find("[data-xray-place-room=terrace]");
    expect(terrace.exists()).toBe(true);
    expect(terrace.attributes("data-outside")).toBeDefined();
    expect(terrace.attributes("data-faded")).toBeUndefined();
    expect(terrace.find("[data-xray-place-thing=terrace-0]").exists()).toBe(
      true,
    );
    expect(
      group.find("[data-xray-place-room=garden]").attributes("data-faded"),
    ).toBeDefined();

    const world = wrapper.find("[data-xray-world]").element;
    const order = [
      ...world.querySelectorAll(
        "[data-xray-place-room], [data-xray-outside-head], [data-xray-loose], [data-xray-corner]",
      ),
    ].map(
      (element) =>
        element.getAttribute("data-xray-place-room") ??
        (element.hasAttribute("data-xray-outside-head")
          ? "outside"
          : element.hasAttribute("data-xray-loose")
            ? "loose"
            : "corner"),
    );
    expect(order).toEqual([
      "loft",
      "bedroom",
      "kitchen",
      "living",
      "storage",
      "outside",
      "terrace",
      "garden",
      "loose",
      "shed",
      "corner",
    ]);
  });

  // The pane of the picture in a window 1920, 1440 and 1280 wide: less
  // Home Assistant's sidebar, 256 wide, and the side of the page, 340 wide
  // (`lg:w-85`).
  const PANES = [1324, 844, 684];
  /** What a pane shows across at rest: life size, its margins kept. */
  const restWidthOf = (pane: number) => pane - 2 * 24;

  // Three storeys, a garden and a driveway marked outside: one under the
  // other they are taller than the wall, two wide they fit.
  const twoWideHome = () =>
    overviewOf(
      ["attic", "up", "down"],
      [
        { id: "loft", floor: "attic" },
        { id: "bedroom", floor: "up" },
        { id: "kitchen", floor: "down" },
        { id: "garden", floor: null, outside: "area" },
        { id: "driveway", floor: null, outside: "area" },
      ],
    );

  it.each(PANES)(
    "stands Outside only as far as a pane %i wide shows at rest",
    (pane) => {
      const restWidth = restWidthOf(pane);
      for (const overview of [twoWideHome(), tallOverview()]) {
        const home = readHome(overview);
        const layout = layoutHome(home, saysNothing, SQUARES, {
          outsideBeside: true,
          restWidth,
        });
        const outside = layout.outside!;
        // Its words wrap to what shows, beside the house or under it.
        expect(outside.head.x + outside.head.width).toBeLessThanOrEqual(
          restWidth,
        );
        // Beside it one area wide: two wide fits none of these panes.
        if (outside.beside) {
          expect(outside.head.width).toBe(
            tileOf(layout, outside.parts[0]!.areas[0]!).width,
          );
        }
        for (const id of outside.parts.flatMap((part) => part.areas)) {
          const tile = tileOf(layout, id);
          expect(tile.x + tile.width, id).toBeLessThanOrEqual(restWidth);
        }
      }
    },
  );

  it("still stands Outside two wide without a pane to fit, and one wide in the widest pane", () => {
    // The home the pane of a 1920 window cut: two wide, past its edge.
    const wide = layoutHome(readHome(twoWideHome()), saysNothing, SQUARES, {
      outsideBeside: true,
    });
    expect(wide.outside?.beside).toBe(true);
    expect(wide.outside!.head.x + wide.outside!.head.width).toBeGreaterThan(
      restWidthOf(PANES[0]!),
    );

    // One wide fits that pane, and stays.
    const tall = layoutHome(readHome(tallOverview()), saysNothing, SQUARES, {
      outsideBeside: true,
      restWidth: restWidthOf(PANES[0]!),
    });
    expect(tall.outside?.beside).toBe(true);
    // Narrower than the house and its column: under the house.
    for (const pane of PANES.slice(1)) {
      expect(
        layoutHome(readHome(tallOverview()), saysNothing, SQUARES, {
          outsideBeside: true,
          restWidth: restWidthOf(pane),
        }).outside?.beside,
      ).toBe(false);
    }
  });

  it.each(PANES)(
    "keeps No room yet clear of Outside in a pane %i wide, never touching",
    (pane) => {
      for (const overview of [twoWideHome(), tallOverview()]) {
        const layout = layoutHome(readHome(overview), saysNothing, SQUARES, {
          outsideBeside: true,
          restWidth: restWidthOf(pane),
        });
        const corner = layout.corner!;
        const head = layout.outside!.head;
        const gap = Math.max(
          head.y - (corner.y + corner.height),
          corner.y - (head.y + head.height),
          head.x - (corner.x + corner.width),
          corner.x - (head.x + head.width),
        );
        expect(gap).toBeGreaterThanOrEqual(GAP);
      }
    },
  );

  it("never cuts Outside under the house at rest on the narrowest phone, its text still 12 pixels", async () => {
    // A phone 320 wide: the pane is the whole window, no sidebar and the
    // side of the page under it. One floor draws a roof, Outside under it.
    const pane = 320;
    const roof = overviewOf(
      ["down"],
      [
        { id: "kitchen", floor: "down" },
        { id: "terrace", floor: "down", outside: "area" },
        { id: "garden", floor: null, outside: "area" },
      ],
    );
    for (const overview of [roof, tallOverview()]) {
      const { wrapper } = await placeAt(pane, overview);
      const transform = (
        wrapper.find("[data-xray-world]").element as HTMLElement
      ).style.transform;
      const [, x, scale] = transform
        .match(/translate\(([-\d.]+)px, [-\d.]+px\) scale\(([\d.]+)\)/u)!
        .map(Number);
      // At rest life size: the smallest text 12 pixels, wrapped, never
      // shrunk to fit.
      expect(scale).toBeGreaterThanOrEqual(1);
      const group = wrapper.find("[data-xray-outside]");
      const drawn = [
        group.find("[data-xray-outside-head]"),
        ...group.findAll("[data-xray-place-room]"),
      ];
      expect(drawn.length).toBeGreaterThan(1);
      for (const element of drawn) {
        const style = (element.element as HTMLElement).style;
        const right =
          x! +
          (Number.parseFloat(style.left) + Number.parseFloat(style.width)) *
            scale!;
        expect(
          right,
          `${element.attributes("data-xray-place-room") ?? "the head"}`,
        ).toBeLessThanOrEqual(pane - 24);
      }
      wrapper.unmount();
      vi.restoreAllMocks();
    }
  });

  it.each(PANES)(
    "never cuts Outside at rest in a pane %i wide: its column and its words whole",
    async (pane) => {
      for (const overview of [twoWideHome(), tallOverview()]) {
        const { wrapper } = await placeAt(pane, overview);
        const transform = (
          wrapper.find("[data-xray-world]").element as HTMLElement
        ).style.transform;
        const [, x, scale] = transform
          .match(/translate\(([-\d.]+)px, [-\d.]+px\) scale\(([\d.]+)\)/u)!
          .map(Number);
        const group = wrapper.find("[data-xray-outside]");
        const drawn = [
          group.find("[data-xray-outside-head]"),
          ...group.findAll("[data-xray-place-room]"),
        ];
        expect(drawn.length).toBeGreaterThan(1);
        for (const element of drawn) {
          const style = (element.element as HTMLElement).style;
          const right =
            x! +
            (Number.parseFloat(style.left) + Number.parseFloat(style.width)) *
              scale!;
          expect(
            right,
            `${element.attributes("data-xray-place-room")}`,
          ).toBeLessThanOrEqual(pane);
        }
        // The house and its column fit the widest pane: nothing to the right.
        if (pane === PANES[0]) {
          expect(wrapper.find("[data-xray-picture-more-right]").exists()).toBe(
            false,
          );
        }
        wrapper.unmount();
        vi.restoreAllMocks();
      }
    },
  );
});
