/**
 * The Problems lens, in plain functions: which ticks it asks again on, the
 * rooms it reads from the answer, the filter, how tall a tile is, and where
 * the house puts each room.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import type {
  XrayArea,
  XrayDevice,
  XrayFloor,
} from "@spook/shared/websocket/xray-overview";
import type {
  XrayProblemDevice,
  XrayProblemRepair,
} from "@spook/shared/websocket/xray-problems";
import { describe, expect, it } from "vitest";
import { problemsMatter } from "../src/composables/xray-problems";
import { readHome, type DrawnArea, type Layout } from "../src/xray";
import { textLines } from "../src/text-lines";
import {
  pastTheEdge,
  roomTileHeight,
  TILE_HEIGHT,
  TILE_WIDTH,
  type PlacedTile as RoomTile,
} from "../src/xray-area";
import {
  COMPACT_WIDTH,
  FINE_WIDTH,
  layoutLook,
  LOOK_NARROWEST,
  LOOK_WIDEST,
  lookWidth,
} from "../src/xray-look-layout";
import {
  filterCount,
  filterLook,
  lookCornerFoot,
  lookTileHeight,
  onlyOtherProblems,
  readLook,
  shownDevices,
  TILE_ITEMS,
  type LookRoom,
} from "../src/xray-problems";
import { problemsAnswer, xrayOverview } from "./home-assistant";

/** Says the key and what goes in it, so a test sees which string it got. */
const t = (key: string, params?: Record<string, unknown>) =>
  params ? `${key} ${JSON.stringify(params)}` : key;
const when = (at: string) => `at ${at}`;
const hass = {
  localize: (key: string) =>
    key === "component.hue.title" ? "Philips Hue" : "",
} as unknown as HomeAssistant;

const problemDevice = (
  overrides: Partial<XrayProblemDevice> = {},
): XrayProblemDevice => ({
  name: "Thing",
  area: "hallway",
  mark: "unreachable",
  unreachable: { at: "2026-12-07T07:20:00Z", exact: false },
  low: null,
  on_battery: false,
  repairs: [],
  ...overrides,
});

const repair = (
  overrides: Partial<XrayProblemRepair> = {},
): XrayProblemRepair => ({
  domain: "spook",
  issue_id: "automation_unknown_entity_references",
  spook: true,
  issue_domain: null,
  severity: "warning",
  translation_key: null,
  placeholders: {},
  created: "2026-12-07T07:00:00Z",
  placed_by: "owner",
  owner: null,
  names: [],
  gone: [],
  gone_kinds: {},
  devices: [],
  areas: ["hallway"],
  floors: [],
  link: "/config/repairs",
  ...overrides,
});

/** The hallway with a plug down, a lock running low and one repair. */
const HALLWAY = problemsAnswer({
  counts: { devices: 2, unreachable: 1, low: 1, repairs: 1, not_in_house: 0 },
  places: [
    {
      area: "hallway",
      floor: "ground",
      devices: ["lock", "plug"],
      fine: 2,
      total: 4,
      repairs: ["hue.bridge"],
    },
    {
      area: "kitchen",
      floor: "ground",
      devices: [],
      fine: 3,
      total: 3,
      repairs: [],
    },
  ],
  devices: {
    lock: problemDevice({
      name: "Front door lock",
      mark: "low",
      unreachable: null,
      low: { entity_id: "sensor.lock_battery", level: 8, said_by: "level" },
    }),
    plug: problemDevice({ name: "Hall plug" }),
  },
  repairs: {
    "hue.bridge": repair({
      domain: "hue",
      issue_id: "bridge",
      spook: false,
      areas: ["hallway"],
    }),
  },
});

describe("when the Problems lens asks again", () => {
  const tick = (changed: string[], areas: string[] = []) => ({
    changed,
    areas,
  });

  it("asks on a repair, a state or a use that changed, anywhere", () => {
    for (const what of ["problems", "states", "usages"]) {
      expect(problemsMatter(tick([what]))).toBe(true);
      expect(problemsMatter(tick([what]), "hallway")).toBe(true);
    }
  });

  it("asks on a room that changed: any for the whole home, its own for a room", () => {
    expect(problemsMatter(tick(["areas"], ["kitchen"]))).toBe(true);
    expect(problemsMatter(tick(["areas"], ["kitchen"]), "hallway")).toBe(false);
    expect(problemsMatter(tick(["areas"], ["hallway"]), "hallway")).toBe(true);
  });

  it("leaves a tick of the links alone, even one that names rooms", () => {
    expect(problemsMatter(tick(["links"]))).toBe(false);
    expect(problemsMatter(tick(["links"], ["kitchen"]))).toBe(false);
    expect(problemsMatter(tick(["links"], ["hallway"]), "hallway")).toBe(false);
    expect(problemsMatter(tick(["energy"], ["hallway"]), "hallway")).toBe(
      false,
    );
  });
});

describe("the rooms, read from the answer", () => {
  const rooms = readLook(HALLWAY, hass, when, t);

  it("lists the devices, not reachable first, then the repairs", () => {
    const hallway = rooms.get("hallway")!;
    expect(hallway.items.map((item) => item.key)).toEqual([
      "plug",
      "lock",
      "hue.bridge",
    ]);
    expect(hallway.items.map((item) => item.kind)).toEqual([
      "unreachable",
      "low",
      "repair",
    ]);
  });

  it("counts devices and repairs apart: 2 of 4 devices, 1 repair", () => {
    const hallway = rooms.get("hallway")!;
    expect(hallway).toMatchObject({
      devices: 2,
      repairs: 1,
      fine: 2,
      total: 4,
    });
  });

  it("says why in a few words, and who raised a repair by its name", () => {
    const [plug, lock, bridge] = rooms.get("hallway")!.items;
    expect(plug!.reason).toBe(
      'xray.focus.tile.at_least {"when":"at 2026-12-07T07:20:00Z"}',
    );
    expect(lock!.reason).toBe('xray.room.tile.low {"level":8}');
    expect(bridge!.reason).toBe("Philips Hue");
    expect(bridge!.spook).toBe(false);
  });

  it("reads a room where nothing wants a look as all fine", () => {
    expect(rooms.get("kitchen")).toMatchObject({
      items: [],
      devices: 0,
      repairs: 0,
      hidden: 0,
    });
  });
});

describe("the filter", () => {
  const rooms = readLook(HALLWAY, hass, when, t);

  it("counts what each filter shows, devices and repairs together under All", () => {
    expect(filterCount(HALLWAY.counts, "all")).toBe(3);
    expect(filterCount(HALLWAY.counts, "unreachable")).toBe(1);
    expect(filterCount(HALLWAY.counts, "low")).toBe(1);
    expect(filterCount(HALLWAY.counts, "repairs")).toBe(1);
  });

  it("shows everything under All, as it was", () => {
    expect(filterLook(rooms, "all")).toBe(rooms);
  });

  it("keeps one kind, and counts what it left out", () => {
    const low = filterLook(rooms, "low").get("hallway")!;
    expect(low.items.map((item) => item.key)).toEqual(["lock"]);
    expect(low.hidden).toBe(2);

    const repairs = filterLook(rooms, "repairs").get("hallway")!;
    expect(repairs.items.map((item) => item.key)).toEqual(["hue.bridge"]);
  });

  it("never calls a room it emptied all fine: what it left out is still there", () => {
    const kitchen = filterLook(rooms, "low").get("kitchen")!;
    const hallway = filterLook(rooms, "unreachable").get("hallway")!;
    expect(kitchen.hidden).toBe(0);
    expect(hallway.hidden).toBeGreaterThan(0);
  });

  it("says a room has only other problems when it left out all of them", () => {
    const unreachable = filterLook(rooms, "unreachable");
    const low = filterLook(rooms, "low");
    // Hall plug is not reachable: the filter shows it.
    expect(onlyOtherProblems(unreachable.get("hallway"))).toBe(false);
    // Fine, so nothing to leave out: that stays all fine.
    expect(onlyOtherProblems(low.get("kitchen"))).toBe(false);
    expect(onlyOtherProblems(undefined)).toBe(false);

    // A room with only a low battery, under Not reachable: left out, all of it.
    const onlyLow = new Map([["hallway", low.get("hallway")!]]);
    const emptied = filterLook(onlyLow, "unreachable").get("hallway")!;
    expect(emptied.items).toEqual([]);
    expect(onlyOtherProblems(emptied)).toBe(true);
  });

  it("counts only the devices the filter shows", () => {
    expect(shownDevices(rooms.get("hallway"))).toBe(2);
    expect(shownDevices(filterLook(rooms, "low").get("hallway"))).toBe(1);
    expect(shownDevices(filterLook(rooms, "repairs").get("hallway"))).toBe(0);
    expect(shownDevices(undefined)).toBe(0);
  });
});

describe("how tall a tile is", () => {
  const area = (name: string, devices = 4): DrawnArea => ({
    id: name,
    name,
    icon: null,
    devices: Array.from({ length: devices }, (_, index) => ({
      id: `${name}${index}`,
      name: `${name}${index}`,
      mark: "device",
      battery: null,
    })),
    unreachable: [],
    low: [],
    outside: false,
  });
  const room = (items: number, length = 10): LookRoom => ({
    items: Array.from({ length: items }, (_, index) => ({
      key: String(index),
      kind: "unreachable",
      name: "x".repeat(length),
      reason: "not reachable",
      spook: false,
    })),
    devices: items,
    repairs: 0,
    fine: 1,
    total: items + 1,
    hidden: 0,
  });

  it("grows a line for each thing that wants a look, up to the most it shows", () => {
    const one = lookTileHeight(area("Hall"), 260, room(1), t);
    const two = lookTileHeight(area("Hall"), 260, room(2), t);
    const most = lookTileHeight(area("Hall"), 260, room(TILE_ITEMS), t);
    const more = lookTileHeight(area("Hall"), 260, room(TILE_ITEMS + 4), t);
    expect(two).toBeGreaterThan(one);
    expect(most).toBeGreaterThan(two);
    // Past the most it shows, only "More" comes along.
    expect(more - most).toBeLessThan(two - one);
  });

  it("has room for its other problems in words, wrapped when narrow", () => {
    const other: LookRoom = { ...room(0), hidden: 3 };
    const long = (key: string) => `${key} ${"word ".repeat(12)}`;
    expect(lookTileHeight(area("Hall"), 260, other, t)).toBe(
      lookTileHeight(area("Hall"), 260, room(0), t),
    );
    expect(lookTileHeight(area("Hall"), 160, other, long)).toBeGreaterThan(
      lookTileHeight(area("Hall"), 160, room(0), long),
    );
  });

  it("gives No room yet room for its foot, wrapped in its narrow column", () => {
    const long = (key: string) => `${key} ${"word ".repeat(12)}`;
    const other: LookRoom = { ...room(0), hidden: 2 };
    // Nothing to say: no foot.
    expect(lookCornerFoot(room(0), t)).toBe(0);
    expect(lookCornerFoot(undefined, t)).toBe(0);
    // One line in a short language, as before.
    expect(lookCornerFoot(room(1), () => "Wants a look: 1")).toBe(20);
    expect(lookCornerFoot(other, () => "Other problems: 2")).toBe(20);
    // A long translation wraps, and the foot grows along.
    expect(lookCornerFoot(room(1), long)).toBeGreaterThan(20);
    expect(lookCornerFoot(other, long)).toBeGreaterThan(20);
  });

  it("grows when a long name wraps, never cuts it", () => {
    expect(lookTileHeight(area("Hall"), 260, room(1, 80), t)).toBeGreaterThan(
      lookTileHeight(area("Hall"), 260, room(1, 10), t),
    );
  });
});

describe("a device's name in a room wraps, and the room grows along", () => {
  const groups = (...names: string[]) => [
    { devices: names.map((name) => ({ name })) },
  ];

  it("keeps the height of two lines for short names", () => {
    expect(roomTileHeight(groups("Lamp", "Hall plug"))).toBe(TILE_HEIGHT);
  });

  it("grows a line for every line the longest name takes past two", () => {
    const long = roomTileHeight(
      groups(
        "Lamp",
        "Motion sensor in the cupboard under the stairs, left side",
      ),
    );
    expect(long).toBeGreaterThan(TILE_HEIGHT);
    expect((long - TILE_HEIGHT) % 17).toBe(0);
  });

  it("starts from a lens's own height, like Energy's taller tiles", () => {
    const long = groups(
      "Motion sensor in the cupboard under the stairs, left side",
    );
    expect(roomTileHeight(long, 148) - 148).toBe(
      roomTileHeight(long) - TILE_HEIGHT,
    );
  });

  it("counts a Japanese or Chinese character as wide as it is tall", () => {
    // Twenty characters at 13 pixels: 260 pixels, three lines of 100.
    const japanese = "玄関の階段下の収納にある人感センサー左側";
    expect(textLines(japanese, 13, 100)).toBe(3);
    expect(roomTileHeight(groups(japanese))).toBe(TILE_HEIGHT + 17);
    expect(roomTileHeight(groups("客厅空调"))).toBe(TILE_HEIGHT);
  });

  it("counts an emoji wider than the text is tall, like the browser draws it", () => {
    // Seven sofas at 13 pixels: about 115 pixels drawn, two lines of 100.
    // Five still fit on one.
    expect(textLines("🛋🛋🛋🛋🛋🛋🛋", 13, 100)).toBe(2);
    expect(textLines("🛋🛋🛋🛋🛋", 13, 100)).toBe(1);
  });

  it("breaks a long word without a space over lines of its own", () => {
    // A capital, an m and a w, 30 small letters: 268 pixels at 13, three
    // lines of 100. After "Der" it starts a line of its own.
    const word = "Bewegungsmelderschranktreppenhaus";
    expect(textLines(word, 13, 100)).toBe(3);
    expect(textLines(`Der ${word}`, 13, 100)).toBe(4);
    expect(roomTileHeight(groups(word))).toBeGreaterThan(TILE_HEIGHT);
  });

  it("counts wide capitals wider than small letters", () => {
    // Eight of W at 13 pixels: 98.8 pixels, still one line of 100.
    expect(textLines("WWWWWWWW", 13, 100)).toBe(1);
    expect(textLines("W".repeat(24), 13, 100)).toBe(3);
    expect(textLines("HALLWAY MOTION SENSOR", 13, 100)).toBe(3);
  });

  it("keeps a short Latin name at the old height, exactly", () => {
    for (const name of ["Hall plug", "Front door lock", "Kitchen motion"]) {
      expect(roomTileHeight(groups("Lamp", name))).toBe(TILE_HEIGHT);
      expect(roomTileHeight(groups(name), 148)).toBe(148);
    }
  });
});

describe("where the house puts each room", () => {
  const device = (id: string, overrides: Partial<XrayDevice> = {}) =>
    ({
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
    }) satisfies XrayDevice;
  const area = (id: string, floor: string | null): XrayArea => ({
    id,
    name: id,
    floor,
    icon: null,
    outside: false,
    outside_from: null,
    devices: [`${id}-1`, `${id}-2`],
  });
  const floor = (id: string, areas: string[]): XrayFloor => ({
    id,
    name: id,
    level: null,
    icon: null,
    outside: false,
    position: 0,
    areas,
  });

  /** Two floors of four rooms each, a garden, and a phone in no room. */
  const HOME = readHome(
    xrayOverview({
      floors: [
        floor("ground", ["living", "kitchen", "hallway", "toilet"]),
        floor("first", ["bedroom", "attic", "office", "bathroom"]),
      ],
      areas: [
        ...["living", "kitchen", "hallway", "toilet"].map((id) =>
          area(id, "ground"),
        ),
        ...["bedroom", "attic", "office", "bathroom"].map((id) =>
          area(id, "first"),
        ),
        area("garden", null),
      ],
      devices: [
        ...[
          "living",
          "kitchen",
          "hallway",
          "toilet",
          "bedroom",
          "attic",
          "office",
          "bathroom",
          "garden",
        ].flatMap((id) => [device(`${id}-1`), device(`${id}-2`)]),
        device("phone", { state: "unavailable" }),
      ],
      no_room: ["phone"],
    }),
  );
  const SIZES = { tile: () => 120, corner: () => 90 };
  const looking = new Set(["living", "kitchen", "hallway"]);
  const wantsALook = (area: DrawnArea) => looking.has(area.id);

  const tileOf = (layout: Layout, id: string) =>
    layout.tiles.find((tile) => tile.area.id === id)!;

  it("is never wider than the frame, so it reads down and never across", () => {
    for (const frame of [390, 640, 1000, 1400]) {
      const layout = layoutLook(HOME, SIZES, frame, wantsALook);
      expect(layout.width).toBeLessThanOrEqual(frame - 2 * 24);
      for (const tile of layout.tiles) {
        expect(tile.x + tile.width).toBeLessThanOrEqual(layout.width);
      }
    }
  });

  it("puts three rooms that want a look side by side on a desktop", () => {
    const layout = layoutLook(HOME, SIZES, 1000, wantsALook);
    const rows = new Set(
      ["living", "kitchen", "hallway"].map((id) => tileOf(layout, id).y),
    );
    expect(rows.size).toBe(1);
    for (const id of looking) {
      const width = tileOf(layout, id).width;
      expect(width).toBeGreaterThanOrEqual(LOOK_NARROWEST);
      expect(width).toBeLessThanOrEqual(LOOK_WIDEST);
    }
  });

  it("makes a room where all is fine narrower", () => {
    const layout = layoutLook(HOME, SIZES, 1000, wantsALook);
    expect(tileOf(layout, "office").width).toBe(FINE_WIDTH);
    expect(tileOf(layout, "office").width).toBeLessThan(
      tileOf(layout, "living").width,
    );
  });

  it("puts what is outside under the house, not beside it", () => {
    const layout = layoutLook(HOME, SIZES, 1000, wantsALook);
    const ground = Math.max(
      ...layout.tiles
        .filter((tile) => !tile.outside)
        .map((tile) => tile.y + tile.height),
    );
    const garden = tileOf(layout, "garden");
    expect(garden.outside).toBe(true);
    expect(garden.y).toBeGreaterThan(ground);
    expect(layout.corner!.y).toBeGreaterThan(ground);
  });

  it("gives the words over what is outside room to wrap, at every width", () => {
    // The sentence as long as it gets in any language: five lines of the
    // column beside the house of Rooms. One line at 768 ran into the garden.
    const SENTENCE = 5 * 150;
    const LINE = 17;
    for (const frame of [390, 640, 768, 900, 1000, 1400]) {
      const layout = layoutLook(HOME, SIZES, frame, wantsALook);
      const head = layout.looseHead!;
      expect(head.beside).toBe(true);
      const lines = Math.ceil(SENTENCE / head.width);
      expect(head.height).toBeGreaterThanOrEqual(22 + 4 + lines * LINE);
      expect(tileOf(layout, "garden").y).toBeGreaterThanOrEqual(
        head.y + head.height,
      );
    }
  });

  it("says something under the squares only when the page asks", () => {
    const asked: (string | undefined)[] = [];
    const sizes = {
      tile: (_area: DrawnArea, _width: number, say: string | undefined) => {
        asked.push(say);
        return 120;
      },
      corner: () => 90,
    };

    // Problems and Connections ask nothing: the same house as before.
    const silent = layoutLook(HOME, sizes, 1000, wantsALook);
    expect(asked.every((say) => say === undefined)).toBe(true);
    expect(silent.tiles.every((tile) => tile.say === undefined)).toBe(true);
    expect(layoutLook(HOME, SIZES, 1000, wantsALook)).toEqual(
      layoutLook(HOME, SIZES, 1000, wantsALook, () => undefined),
    );

    // Rooms says the first thing that needs a look, and sizes the tile for it.
    asked.length = 0;
    const said = layoutLook(HOME, sizes, 1000, wantsALook, (area) =>
      area.id === "garden" ? "Not reachable: 2." : undefined,
    );
    expect(asked).toContain("Not reachable: 2.");
    expect(tileOf(said, "garden").say).toBe("Not reachable: 2.");
    expect(tileOf(said, "living").say).toBeUndefined();
  });

  it("names a floor beside its rooms on a desktop, over them on a phone", () => {
    const wide = layoutLook(HOME, SIZES, 1000, wantsALook);
    const narrow = layoutLook(HOME, SIZES, 390, wantsALook);
    expect(wide.rails.every((rail) => rail.above === undefined)).toBe(true);
    expect(narrow.rails.every((rail) => rail.above !== undefined)).toBe(true);
    expect(390).toBeLessThan(COMPACT_WIDTH);
  });

  it("on a phone, gives a room the width of the house, one whole room at a time", () => {
    const layout = layoutLook(HOME, SIZES, 390, wantsALook);
    const living = tileOf(layout, "living");
    const kitchen = tileOf(layout, "kitchen");
    expect(kitchen.y).toBeGreaterThan(living.y);
    expect(living.width).toBe(lookWidth(living.width));
  });

  it("fills a row evenly, never narrower than the narrowest", () => {
    expect(lookWidth(800)).toBeCloseTo((800 - 2 * 12) / 3);
    // One room in a row: as wide as the widest, never the whole row.
    expect(lookWidth(400)).toBe(LOOK_WIDEST);
    expect(lookWidth(200)).toBe(200);
  });
});

describe("what is past the right edge of a room", () => {
  /** Devices with their middle here, and one door. */
  const room = (middles: number[], door?: { x: number; width: number }) => ({
    tiles: new Map(
      middles.map((x, index): [string, RoomTile] => [
        `device${index}`,
        { x, y: 100, device: {} as RoomTile["device"] },
      ]),
    ),
    doors: door ? [{ ...door, y: 0, height: 80, door: {} as never }] : [],
  });
  const atRest = { x: 0, scale: 1 };

  it("says nothing when everything is in view", () => {
    expect(pastTheEdge(room([100, 250]), atRest, 390)).toEqual([]);
  });

  it("counts the devices and doors past the edge, left first", () => {
    const past = pastTheEdge(
      room([100, 600, 450], { x: 700, width: 200 }),
      atRest,
      390,
    );
    expect(past).toHaveLength(3);
    expect(past.map((span) => span.start)).toEqual([
      450 - TILE_WIDTH / 2,
      600 - TILE_WIDTH / 2,
      700,
    ]);
  });

  it("counts a device the edge cuts in two", () => {
    expect(pastTheEdge(room([100, 370]), atRest, 390)).toHaveLength(1);
  });

  it("follows the view: panned far enough, nothing is past the edge", () => {
    expect(pastTheEdge(room([100, 600]), { x: -300, scale: 1 }, 390)).toEqual(
      [],
    );
  });

  it("says nothing before the box is measured", () => {
    expect(pastTheEdge(room([100, 600]), atRest, 0)).toEqual([]);
  });

  it("counts a device with twins once", () => {
    const tile = { x: 600, y: 100, device: {} as RoomTile["device"] };
    const twins = {
      tiles: new Map([
        ["a", tile],
        ["b", tile],
      ]),
      doors: [],
    };
    expect(pastTheEdge(twins, atRest, 390)).toHaveLength(1);
  });
});
