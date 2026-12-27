/**
 * X-ray's picture: what is drawn, and where. Plain functions, so the same
 * home must give the same picture, every time.
 */
import type {
  XrayArea,
  XrayDevice,
  XrayFloor,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import {
  columnsIn,
  COLUMN_WIDTH,
  HOUSE_WIDTH,
  HOUSE_X,
  layoutHome,
  minWidth,
  nextSaid,
  readHome,
  saidKey,
  shapeOf,
  squaresSaid,
  nameHeight,
  tileHeight,
  type Layout,
  type SayOf,
} from "../src/xray";
import { textLines } from "../src/text-lines";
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

const area = (
  id: string,
  floor: string | null,
  devices: string[] = [],
): XrayArea => ({
  id,
  name: id,
  floor,
  icon: null,
  outside: false,
  outside_from: null,
  devices,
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

/**
 * A home of floors, each with areas of a few devices: `{ top: { attic: 3 } }`.
 * Floors top down, as Home Assistant hands them.
 */
const home = (
  floors: Record<string, Record<string, number>>,
  extra: {
    loose?: Record<string, number>;
    noRoom?: number;
    devices?: XrayDevice[];
  } = {},
): XrayOverview => {
  const devices: XrayDevice[] = [...(extra.devices ?? [])];
  const areas: XrayArea[] = [];
  const make = (areaId: string, count: number, floorId: string | null) => {
    const ids = Array.from(
      { length: count },
      (_, index) => `${areaId}-${index}`,
    );
    devices.push(...ids.map((id) => device(id)));
    areas.push(area(areaId, floorId, ids));
  };

  const floorRows = Object.entries(floors).map(([floorId, floorAreas]) => {
    for (const [areaId, count] of Object.entries(floorAreas)) {
      make(areaId, count, floorId);
    }
    return floor(floorId, Object.keys(floorAreas));
  });
  for (const [areaId, count] of Object.entries(extra.loose ?? {})) {
    make(areaId, count, null);
  }
  const noRoom = Array.from({ length: extra.noRoom ?? 0 }, (_, index) => {
    const row = device(`nowhere-${index}`);
    devices.push(row);
    return row.id;
  });

  return xrayOverview({
    floors: floorRows,
    areas,
    devices,
    no_room: noRoom,
    counts: {
      floors: floorRows.length,
      areas: areas.length,
      devices: devices.length,
      things: devices.length,
      entities: devices.length * 3,
      hubs: 0,
      no_room: noRoom.length,
      services: 0,
      unavailable: 0,
      disabled: 0,
    },
  });
};

const nothingToSay: SayOf = () => undefined;
const draw = (overview: XrayOverview, sayOf = nothingToSay): Layout =>
  layoutHome(readHome(overview), sayOf);

const tileOf = (layout: Layout, id: string) => {
  const tile = layout.tiles.find((placed) => placed.area.id === id);
  if (!tile) {
    throw new Error(`No tile for ${id}`);
  }
  return tile;
};

const overlap = (
  first: { x: number; y: number; width: number; height: number },
  second: { x: number; y: number; width: number; height: number },
) =>
  first.x < second.x + second.width &&
  second.x < first.x + first.width &&
  first.y < second.y + second.height &&
  second.y < first.y + first.height;

describe("reading the home", () => {
  it("keeps the floors in the order Home Assistant hands them, top down", () => {
    const read = readHome(
      home({ attic: { loft: 1 }, first: { bedroom: 2 }, ground: { hall: 1 } }),
    );

    expect(read.floors.map((item) => item.id)).toEqual([
      "attic",
      "first",
      "ground",
    ]);
    expect(read.floors.map((item) => item.devices)).toEqual([1, 2, 1]);
  });

  it("draws one square per physical thing: the twin follows its leader", () => {
    const overview = home({}, {});
    overview.devices = [
      device("lamp"),
      device("lamp-matter", { twin_of: "lamp" }),
      device("weather", { kind: "service" }),
    ];
    overview.areas = [
      area("kitchen", null, ["lamp", "lamp-matter", "weather"]),
    ];
    overview.counts = { ...overview.counts, devices: 3, areas: 1 };

    const read = readHome(overview);

    expect(read.loose[0]?.devices.map((item) => item.id)).toEqual(["lamp"]);
    expect(read.counts.services).toBe(1);
  });

  it("draws every device that is not a twin of another", () => {
    const overview = home({}, {});
    overview.devices = [device("lamp"), device("lamp-matter")];
    overview.areas = [area("kitchen", null, ["lamp", "lamp-matter"])];

    expect(readHome(overview).loose[0]?.devices).toHaveLength(2);
  });

  it("counts each physical thing once, and services apart", () => {
    const overview = home(
      { ground: { hall: 2 } },
      {
        devices: [
          device("lamp-matter", { twin_of: "hall-0" }),
          device("weather", { kind: "service" }),
        ],
      },
    );
    overview.counts = { ...overview.counts, devices: 4, things: 3 };

    const read = readHome(overview);

    // The twin is the lamp it is part of, the weather lives nowhere.
    expect(read.counts.devices).toBe(2);
    expect(read.counts.services).toBe(1);
  });

  it("marks a square by what the device does, never by colour alone", () => {
    const overview = home({}, {});
    overview.devices = [
      device("plain"),
      device("hub", { kind: "hub" }),
      device("gone", { state: "unavailable" }),
      device("off", { state: "disabled" }),
      device("empty", { battery: 8, battery_low: true }),
      device("guessed", { battery: 3 }),
    ];
    overview.areas = [
      area(
        "hall",
        null,
        overview.devices.map((item) => item.id),
      ),
    ];

    const read = readHome(overview);

    expect(
      Object.fromEntries(
        read.loose[0]!.devices.map((item) => [item.id, item.mark]),
      ),
    ).toEqual({
      plain: "device",
      hub: "hub",
      gone: "unreachable",
      off: "off",
      empty: "low",
      // Low is the backend's call, by Spook's setting: the page never guesses.
      guessed: "device",
    });
    expect(read.unreachable.map((noted) => noted.device.id)).toEqual(["gone"]);
    expect(read.low.map((noted) => noted.device.id)).toEqual(["empty"]);
    expect(read.off).toBe(1);
  });

  it("shows the battery of a twin on its leader's square", () => {
    const overview = home({}, {});
    overview.devices = [
      device("lamp", { battery: null }),
      device("lamp-matter", { twin_of: "lamp", battery: 4, battery_low: true }),
    ];
    overview.areas = [area("hall", null, ["lamp", "lamp-matter"])];

    const read = readHome(overview);

    expect(read.loose[0]?.devices).toEqual([
      expect.objectContaining({ id: "lamp", mark: "low", battery: 4 }),
    ]);
    expect(read.low.map((noted) => noted.device.id)).toEqual(["lamp"]);
  });

  it("keeps a thing on while a twin of it still works", () => {
    const overview = home({}, {});
    overview.devices = [
      // The leader has the room, but its integration is switched off.
      device("lamp", { state: "disabled" }),
      device("lamp-matter", { twin_of: "lamp" }),
      device("plug", { state: "disabled" }),
      device("plug-matter", { twin_of: "plug", state: "disabled" }),
    ];
    overview.areas = [area("hall", null, ["lamp", "plug"])];

    const read = readHome(overview);

    expect(
      Object.fromEntries(
        read.loose[0]!.devices.map((item) => [item.id, item.mark]),
      ),
    ).toEqual({ lamp: "device", plug: "off" });
    expect(read.off).toBe(1);
  });

  it("draws a hub as a hub when a twin of it is one", () => {
    const overview = home({}, {});
    overview.devices = [
      device("bridge"),
      device("bridge-hub", { twin_of: "bridge", kind: "hub" }),
    ];
    overview.areas = [area("hall", null, ["bridge"])];

    const read = readHome(overview);

    expect(read.loose[0]?.devices[0]?.mark).toBe("hub");
    expect(read.counts.hubs).toBe(1);
  });

  it("lists the low batteries emptiest first", () => {
    const overview = home({}, {});
    overview.devices = [
      device("half", { battery: 15, battery_low: true }),
      device("empty", { battery: 2, battery_low: true }),
    ];
    overview.areas = [area("hall", null, ["half", "empty"])];

    expect(readHome(overview).low.map((noted) => noted.device.id)).toEqual([
      "empty",
      "half",
    ]);
  });
});

describe("the shape of the home", () => {
  it("is a house for two floors or more", () => {
    expect(shapeOf(readHome(home({ up: { a: 1 }, down: { b: 1 } })))).toBe(
      "house",
    );
  });

  it("is one roof for one floor", () => {
    expect(shapeOf(readHome(home({ ground: { a: 1 } })))).toBe("roof");
  });

  it("is one roof without floors, with every area under it", () => {
    const layout = draw(home({}, { loose: { kitchen: 2, garden: 1 } }));

    expect(layout.shape).toBe("roof");
    expect(layout.noFloors).toBeDefined();
    expect(layout.looseHead).toBeUndefined();
    expect(layout.tiles.every((tile) => !tile.outside)).toBe(true);
  });
});

describe("where everything goes", () => {
  const twoFloors = () =>
    home(
      {
        attic: { loft: 4, laundry: 3 },
        first: { bedroom: 14, kids: 12, landing: 5, bathroom: 8, office: 19 },
        ground: { living: 23, kitchen: 17, hallway: 9, toilet: 3, utility: 11 },
      },
      { loose: { garden: 12, garage: 8 }, noRoom: 12 },
    );

  it("draws the same home the same way, every time", () => {
    expect(draw(twoFloors())).toEqual(draw(twoFloors()));
  });

  it("puts a small top floor in the gable, above the floors below", () => {
    const layout = draw(twoFloors());

    const loft = tileOf(layout, "loft");
    const bedroom = tileOf(layout, "bedroom");
    const living = tileOf(layout, "living");
    expect(loft.y + loft.height).toBeLessThan(bedroom.y);
    expect(bedroom.y + bedroom.height).toBeLessThan(living.y);
    // In the middle of the house, under the ridge.
    const middle =
      loft.x +
      (tileOf(layout, "laundry").x + tileOf(layout, "laundry").width - loft.x) /
        2;
    expect(Math.abs(middle - (HOUSE_X + HOUSE_WIDTH / 2))).toBeLessThan(1);
  });

  it("keeps a full room in the gable inside the roof", () => {
    const layout = draw(home({ top: { a: 75 }, bottom: { e: 1 } }));

    const attic = tileOf(layout, "a");
    const roof = layout.lines.find((line) => line.kind === "roof")!;
    const [left, apex] = [...roof.d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map(
      ([, x, y]) => ({ x: Number(x), y: Number(y) }),
    );
    // How far the roof reaches from the middle, at the top of the room.
    const reach =
      ((apex!.x - left!.x) * (attic.y - apex!.y)) / (left!.y - apex!.y);

    expect(attic.y + attic.height).toBeLessThan(left!.y);
    expect(attic.width / 2).toBeLessThanOrEqual(reach);
  });

  it("keeps the roof in proportion for the widest row the gable takes", () => {
    // A row takes the gable up to half the house wide, so the roof always
    // reaches past it with room to spare, however full or long-named the
    // rooms are, and whatever they say.
    const sayOf: SayOf = () => "Something needs a look here, ".repeat(4);
    const names = ["a", "living room", "a room with a rather long name"];
    for (const name of names) {
      for (const count of [1, 20, 40, 60, 75, 77, 78, 120]) {
        for (const rooms of [1, 2, 3]) {
          const top = Object.fromEntries(
            Array.from({ length: rooms }, (_, index) => [
              `${name} ${index}`,
              count,
            ]),
          );
          const layout = draw(home({ top, bottom: { e: 1 } }), sayOf);

          const roof = layout.lines.find((line) => line.kind === "roof")!;
          const [left, apex] = [
            ...roof.d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g),
          ].map(([, x, y]) => ({ x: Number(x), y: Number(y) }));
          const gable = layout.tiles.filter((tile) => tile.y < left!.y);
          if (gable.length === 0) {
            continue;
          }

          const rowTop = Math.min(...gable.map((tile) => tile.y));
          const rowBottom = Math.max(
            ...gable.map((tile) => tile.y + tile.height),
          );
          const rowLeft = Math.min(...gable.map((tile) => tile.x));
          const reach =
            ((apex!.x - left!.x) * (rowTop - apex!.y)) / (left!.y - apex!.y);
          expect(apex!.x - rowLeft).toBeLessThanOrEqual(reach);
          // The row sits just under the ghost, not far below it.
          expect(rowTop - apex!.y).toBeLessThanOrEqual(rowBottom - rowTop + 40);
        }
      }
    }
  });

  it("lowers the roof when the top floor does not fit in the gable", () => {
    const layout = draw(
      home({
        top: { a: 30, b: 30, c: 30, d: 30 },
        bottom: { e: 1 },
      }),
    );

    expect(layout.ghost.y).toBe(108 - 40);
    expect(tileOf(layout, "a").x).toBe(HOUSE_X + 16);
  });

  it("keeps every area of a floor inside the walls, side by side", () => {
    const layout = draw(twoFloors());

    for (const tile of layout.tiles.filter((placed) => !placed.outside)) {
      expect(tile.x).toBeGreaterThanOrEqual(HOUSE_X);
      expect(tile.x + tile.width).toBeLessThanOrEqual(HOUSE_X + HOUSE_WIDTH);
      expect(tile.width).toBeGreaterThanOrEqual(minWidth(tile.area) - 0.001);
    }
    for (const [index, tile] of layout.tiles.entries()) {
      for (const other of layout.tiles.slice(index + 1)) {
        expect(overlap(tile, other)).toBe(false);
      }
    }
  });

  it("stands the areas on no floor beside the house, on its ground", () => {
    const layout = draw(twoFloors());

    const garage = tileOf(layout, "garage");
    expect(garage.outside).toBe(true);
    expect(garage.x).toBe(HOUSE_X + HOUSE_WIDTH + 48);
    expect(garage.width).toBe(COLUMN_WIDTH);
    expect(layout.looseHead?.beside).toBe(true);
    // Under No room yet, never on top of it.
    expect(overlap(garage, layout.corner!)).toBe(false);
    expect(overlap(tileOf(layout, "garden"), layout.corner!)).toBe(false);
  });

  it("moves the areas on no floor below the house once they do not fit beside it", () => {
    const layout = draw(
      home(
        { up: { a: 1 }, down: { b: 1 } },
        { loose: { one: 30, two: 30, three: 30, four: 30 }, noRoom: 40 },
      ),
    );

    expect(layout.looseHead?.beside).toBe(false);
    const ground = Math.max(
      ...layout.tiles
        .filter((tile) => !tile.outside)
        .map((tile) => tile.y + tile.height),
    );
    for (const id of ["one", "two", "three", "four"]) {
      expect(tileOf(layout, id).y).toBeGreaterThan(ground);
    }
  });

  it("puts No room yet beside the house only when there are things without one", () => {
    expect(draw(twoFloors()).corner).toBeDefined();
    expect(draw(home({ up: { a: 1 }, down: { b: 1 } })).corner).toBeUndefined();
  });

  it("makes room for a No room yet corner taller than the house", () => {
    const layout = draw(
      home({ up: { a: 1 }, down: { b: 1 } }, { noRoom: 400 }),
    );

    expect(layout.corner).toBeDefined();
    expect(layout.height).toBeGreaterThan(
      layout.corner!.y + layout.corner!.height,
    );
  });

  it("keeps an empty floor as an empty storey", () => {
    const layout = draw(home({ up: { a: 1 }, middle: {}, down: { b: 1 } }));

    expect(layout.emptyFloors.map((empty) => empty.floor.id)).toEqual([
      "middle",
    ]);
    expect(layout.rails.map((rail) => rail.floor.id)).toEqual([
      "up",
      "middle",
      "down",
    ]);
  });

  it("never puts more squares in a row than a tile has room for", () => {
    // Padding and the border take 26 pixels, a square and its gap 14, and
    // the last square in a row needs no gap.
    for (let width = 84; width <= 920; width++) {
      const columns = columnsIn(width);
      expect(columns * 14 - 5).toBeLessThanOrEqual(width - 26);
      expect((columns + 1) * 14 - 5).toBeGreaterThan(width - 26);
    }
  });

  it("gives a tile room for what it says", () => {
    const quiet = tileOf(draw(home({ ground: { hall: 3 } })), "hall");
    const talking = tileOf(
      draw(home({ ground: { hall: 3 } }), () => "A lamp is not reachable."),
      "hall",
    );

    expect(talking.say).toBe("A lamp is not reachable.");
    expect(talking.height).toBeGreaterThanOrEqual(quiet.height);
  });

  it("puts the areas of one roof below it when they are on no floor", () => {
    const layout = draw(
      home({ ground: { hall: 3 } }, { loose: { garden: 2 } }),
    );

    const card = tileOf(layout, "hall");
    const garden = tileOf(layout, "garden");
    expect(garden.outside).toBe(true);
    expect(garden.y).toBeGreaterThan(card.y + card.height);
  });
});

const SPRINKLER = "Sprinkler is not reachable.";

describe("the name of a tile", () => {
  const named = (name: string) => {
    const [bedroom] = readHome(home({ up: { bedroom: 3 } })).floors[0]!.areas;
    return { ...bedroom!, name };
  };

  it("takes the lines a long name wraps over, at a phone's width", () => {
    const short = tileHeight(named("Hall"), 160, undefined);
    const long = tileHeight(
      named("Bedroom of the twins under the roof"),
      160,
      undefined,
    );

    expect(long - short).toBeGreaterThanOrEqual(20);
    expect((long - short) % 20).toBe(0);
  });

  it("counts the gap on both sides of the name when a count sits beside it", () => {
    // The icon, the name and the count: three in a row, two gaps of 7 px.
    // The name has the tile less its padding and border, the icon, both
    // gaps, and the count with its own padding: a 2 is 4 + 8 wide.
    const area = named("Office and guest room under the roof");
    for (let width = 120; width <= 400; width++) {
      const room = width - (2 * 12 + 2) - 18 - 2 * 7 - (4 + 8);
      expect(nameHeight(area, width, 4 + 8)).toBeGreaterThanOrEqual(
        20 * textLines(area.name, 13.5, room),
      );
    }
  });

  it("keeps a name that fits on its one line", () => {
    expect(tileHeight(named("Hall"), 160, undefined)).toBe(
      tileHeight(named("Bedroom"), 160, undefined),
    );
  });
});

describe("what a tile says, as drawn", () => {
  // Bedroom upstairs, the kitchen and the hall under it.
  const twoFloors = () =>
    readHome(home({ up: { bedroom: 3 }, down: { kitchen: 4, hall: 2 } }));
  const sayOf: SayOf = (area) =>
    area.id === "bedroom" ? "Ceiling light is not reachable." : undefined;

  it("takes the measured height over the guess from its length", () => {
    const [bedroom] = twoFloors().floors[0]!.areas;
    const guessed = tileHeight(bedroom!, 200, "Short.");

    expect(tileHeight(bedroom!, 200, "Short.", 90)).toBe(guessed - 15 + 90);
    // However long the guess thought it was.
    expect(tileHeight(bedroom!, 200, "Long. ".repeat(40), 90)).toBeGreaterThan(
      guessed + 60,
    );
    // Nothing to say, nothing measured counts.
    expect(tileHeight(bedroom!, 200, undefined, 90)).toBe(
      tileHeight(bedroom!, 200, undefined),
    );
  });

  it("grows the tile and moves what is under it down, at the same widths", () => {
    const guessed = layoutHome(twoFloors(), sayOf);
    const measured = layoutHome(
      twoFloors(),
      sayOf,
      squaresSaid(
        new Map([
          [
            saidKey(
              "bedroom",
              "Ceiling light is not reachable.",
              tileOf(guessed, "bedroom").width,
            ),
            150,
          ],
        ]),
      ),
    );

    expect(tileOf(measured, "bedroom").height).toBeGreaterThan(
      tileOf(guessed, "bedroom").height + 100,
    );
    expect(tileOf(measured, "kitchen").y).toBeGreaterThan(
      tileOf(guessed, "kitchen").y + 100,
    );
    // The sentence wraps at the width it was measured at: a height that
    // came back never changes where it wraps, so it is measured once.
    for (const tile of guessed.tiles) {
      expect(tileOf(measured, tile.area.id).width).toBe(tile.width);
      expect(tileOf(measured, tile.area.id).x).toBe(tile.x);
    }
  });

  it("keeps an area on no floor where it is, measured at two widths", () => {
    const outside = readHome(
      home({ up: { a: 1 }, down: { b: 1 } }, { loose: { garden: 1 } }),
    );
    const says: SayOf = (area) =>
      area.id === "garden" ? SPRINKLER : undefined;
    expect(layoutHome(outside, says).looseHead?.beside).toBe(true);

    // Measured beside the house, too tall for it: below the house, wider.
    const tall = new Map([[saidKey("garden", SPRINKLER, COLUMN_WIDTH), 2000]]);
    const below = layoutHome(outside, says, squaresSaid(tall));
    expect(below.looseHead?.beside).toBe(false);
    const wide = tileOf(below, "garden").width;
    expect(wide).toBeGreaterThan(COLUMN_WIDTH);

    // Measured again below, where it is short. Taken for the column, that
    // would put it back beside the house, and the two would never settle.
    const short = saidKey("garden", SPRINKLER, wide);
    expect(
      layoutHome(outside, says, squaresSaid(new Map([[short, 20]]))).looseHead
        ?.beside,
    ).toBe(true);
    const both = layoutHome(
      outside,
      says,
      squaresSaid(new Map([...tall, [short, 20]])),
    );
    expect(both.looseHead?.beside).toBe(false);
    expect(tileOf(both, "garden").width).toBe(wide);
  });

  it("forgets how tall a sentence was once the area says another", () => {
    const outside = readHome(
      home({ up: { a: 1 }, down: { b: 1 } }, { loose: { garden: 1 } }),
    );
    // A long warning was measured too tall for the column: below the house.
    const long = "Sprinkler, pump and valve are not reachable.";
    const below = layoutHome(
      outside,
      (area) => (area.id === "garden" ? long : undefined),
      squaresSaid(new Map([[saidKey("garden", long, COLUMN_WIDTH), 2000]])),
    );
    const wide = tileOf(below, "garden").width;
    const before = new Map([
      [saidKey("garden", long, COLUMN_WIDTH), 2000],
      [saidKey("garden", long, wide), 60],
    ]);

    // Now it says less. Its tile, drawn below still, is measured again.
    const short = (area: { id: string }) =>
      area.id === "garden" ? SPRINKLER : undefined;
    const drawn = layoutHome(outside, short, squaresSaid(before));
    expect(drawn.looseHead?.beside).toBe(true);
    const after = nextSaid(
      before,
      [[saidKey("garden", SPRINKLER, COLUMN_WIDTH), 20]],
      drawn.tiles,
    )!;

    // What the long warning measured is gone: the short one fits beside.
    expect([...after.keys()]).toEqual([
      saidKey("garden", SPRINKLER, COLUMN_WIDTH),
    ]);
    expect(
      layoutHome(outside, short, squaresSaid(after)).looseHead?.beside,
    ).toBe(true);
    // Measured again the same: nothing changed, nothing laid out again.
    expect(
      nextSaid(
        after,
        [[saidKey("garden", SPRINKLER, COLUMN_WIDTH), 20]],
        layoutHome(outside, short, squaresSaid(after)).tiles,
      ),
    ).toBeUndefined();
  });

  it("forgets a sentence no area says any more, while the others measure the same", () => {
    const outside = readHome(
      home({ up: { a: 1 }, down: { b: 1 } }, { loose: { garden: 1 } }),
    );
    const said = (area: { id: string }) =>
      area.id === "garden"
        ? SPRINKLER
        : area.id === "a"
          ? "Lamp is off."
          : undefined;
    const before = new Map([
      [saidKey("garden", SPRINKLER, COLUMN_WIDTH), 20],
      [
        saidKey(
          "a",
          "Lamp is off.",
          tileOf(layoutHome(outside, said), "a").width,
        ),
        20,
      ],
    ]);

    // The garden says nothing now; the lamp says the same, as tall.
    const quiet = (area: { id: string }) =>
      area.id === "a" ? "Lamp is off." : undefined;
    const drawn = layoutHome(outside, quiet, squaresSaid(before));
    const lamp = saidKey("a", "Lamp is off.", tileOf(drawn, "a").width);
    const after = nextSaid(before, [[lamp, 20]], drawn.tiles);

    // Not unchanged: the garden's warning is forgotten, said again it is
    // measured again.
    expect(after && [...after.keys()]).toEqual([lamp]);
  });

  it("draws the same house with nothing measured as with the guess", () => {
    expect(layoutHome(twoFloors(), sayOf, squaresSaid(new Map()))).toEqual(
      layoutHome(twoFloors(), sayOf),
    );
  });
});
