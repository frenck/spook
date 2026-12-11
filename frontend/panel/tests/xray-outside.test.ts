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
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cornerHeight,
  homeOfFloor,
  minWidth,
  readHome,
  tileHeight,
  type DrawnArea,
  type Home,
  type Layout,
  type Sizes,
} from "../src/xray";
import { LOOK_NARROWEST, layoutLook } from "../src/xray-look-layout";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";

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

  it("on a phone, draws what is outside as wide as the rooms of the house", () => {
    const home = readHome(
      overviewOf(
        ["up", "down"],
        [
          { id: "bedroom", floor: "up" },
          { id: "kitchen", floor: "down" },
          { id: "shed", floor: "down", outside: "area", devices: 0 },
          { id: "garage", floor: "down", outside: "area" },
        ],
      ),
    );
    const layout = look(home, 390);

    const house = tileOf(layout, "kitchen").width;
    expect(tileOf(layout, "shed").width).toBe(house);
    expect(tileOf(layout, "garage").width).toBe(house);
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
  const { hass, state } = homeAssistant();
  state.xray = overview;
  const mounted = await mountPanel(hass, "/xray");
  await flushPromises();
  return mounted;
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

const LENSES = [
  ["Problems", "/xray?view=picture&lens=problems"],
  ["Energy, now", "/xray?view=picture&lens=energy"],
  ["Energy, today", "/xray?view=picture&lens=energy&energy=today"],
  ["Always on", "/xray?view=picture&lens=energy&energy=always_on"],
  ["What uses it", "/xray?view=picture&lens=who_uses"],
] as const;

describe("what is marked outside, in the other lenses", () => {
  it.each(LENSES)(
    "stands apart from the house in %s, beside it or under it",
    async (_, address) => {
      for (const width of [1100, 358]) {
        const { wrapper } = await lensAt(
          terraceHome(),
          address,
          width,
          measuring,
        );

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
