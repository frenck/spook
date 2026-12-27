/**
 * If a hub went away, read: what is sure apart from what is not, each place
 * once, and how much of the home that is, in fixed bands.
 */
import type {
  XrayBehindPlace,
  XrayBehindUses,
  XrayImpact,
} from "@spook/shared/websocket/xray-impact";
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import { FIT_MARGIN } from "../src/composables/pan-zoom";
import {
  blocksBelow,
  cutsThrough,
  hasBehind,
  hubLineY,
  hubOnlyLine,
  panPastCut,
  panToNext,
  readHub,
  restingHeight,
  revealCard,
  roomUnder,
  rowOf,
  SHARE_BANDS,
  shareBand,
  wholeCut,
} from "../src/xray-hub";

const place = (
  id: string,
  overrides: Partial<XrayBehindPlace> = {},
): XrayBehindPlace => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  edit_url: null,
  off: null,
  blueprint: null,
  device: false,
  entities: [],
  through: [],
  unsure: [],
  roles: [],
  ...overrides,
});

const places = (uses: Partial<XrayBehindUses> = {}): XrayBehindUses => ({
  automation: [],
  script: [],
  scene: [],
  group: [],
  helper: [],
  template: [],
  dashboard: [],
  ...uses,
});

const impact = (
  behind: Partial<XrayImpact["behind"]> = {},
  uses: Partial<XrayBehindUses> = {},
  unsure: XrayImpact["not_read"]["unsure"] = [],
): XrayImpact => ({
  thing: { device_id: "stick", entity_id: null },
  devices: ["stick"],
  uses: places(uses),
  behind: {
    devices: ["lamp", "motion"],
    another_network: [],
    uses: places(),
    reached: places(),
    ...behind,
  },
  not_read: {
    dashboards_not_loaded: [],
    dashboards_drawn_by_home_assistant: [],
    disabled: { automation: 0, script: 0 },
    unsure,
    devices_read_in: ["automation", "script"],
    yaml_template_entities_read_for: ["area", "floor", "label"],
  },
});

const device = (
  id: string,
  overrides: Partial<XrayDevice> = {},
): XrayDevice => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  kind: "device",
  integration: "zha",
  hub: null,
  part_of: null,
  same_as: [],
  state: "ok",
  battery: null,
  domain: null,
  integration_name: "Zigbee",
  battery_low: false,
  area_inherited: false,
  area_from_whole: false,
  icon: null,
  twin_of: null,
  ...overrides,
});

const overview = (): XrayOverview => ({
  floors: [
    {
      id: "up",
      name: "Upstairs",
      level: 1,
      icon: null,
      outside: false,
      position: 0,
      areas: ["bedroom"],
    },
    {
      id: "down",
      name: "Downstairs",
      level: 0,
      icon: null,
      outside: false,
      position: 1,
      areas: ["hall"],
    },
  ],
  areas: [
    {
      id: "bedroom",
      name: "Bedroom",
      floor: "up",
      icon: null,
      outside: false,
      outside_from: null,
      devices: ["lamp"],
    },
    {
      id: "hall",
      name: "Hall",
      floor: "down",
      icon: null,
      outside: false,
      outside_from: null,
      devices: ["motion"],
    },
  ],
  devices: [
    device("stick", { kind: "hub" }),
    device("lamp", { hub: "stick" }),
    device("motion", { hub: "stick" }),
    device("bridge", { kind: "hub", integration_name: "Hue" }),
    device("bulb", { hub: "bridge", integration_name: "Hue" }),
    device("bulb2", { hub: "bridge", integration_name: "Hue" }),
    device("tv", { integration: "cast", integration_name: "Google Cast" }),
    device("weather", { kind: "service" }),
  ],
  no_room: ["stick", "bridge", "bulb", "bulb2", "tv"],
  services: ["weather"],
  counts: {
    floors: 2,
    areas: 2,
    devices: 8,
    entities: 0,
    hubs: 2,
    no_room: 5,
    services: 1,
    unavailable: 0,
    disabled: 0,
    things: 8,
  },
});

describe("readHub", () => {
  it("has a page for any device with something behind it", () => {
    expect(hasBehind(impact())).toBe(true);
    expect(hasBehind(impact({ devices: [], another_network: ["bulb"] }))).toBe(
      true,
    );
    expect(hasBehind(impact({ devices: [] }))).toBe(false);
  });

  it("puts what is behind it by floor in the user's order, then by room", () => {
    const reading = readHub(impact(), overview());

    expect(reading.floors.map((floor) => floor.name)).toEqual([
      "Upstairs",
      "Downstairs",
    ]);
    expect(reading.behind).toBe(2);
    expect(reading.rooms).toBe(2);
  });

  it("never counts what may find another way among what leans on it for certain", () => {
    const reading = readHub(
      impact({
        another_network: ["bulb"],
        uses: places({
          automation: [
            place("night", { roles: ["starts"], devices: ["lamp"] }),
            place("hue", {
              roles: ["does"],
              devices: ["bulb"],
              another_network: true,
            }),
          ],
        }),
      }),
      overview(),
    );

    expect(reading.places).toBe(1);
    expect(reading.groups.flatMap((group) => group.rows)).toHaveLength(1);
    expect(reading.mayFindWayPlaces.map((row) => row.place.id)).toEqual([
      "hue",
    ]);
    expect(reading.behind).toBe(2);
    expect(reading.mayFindWay.map((each) => each.id)).toEqual(["bulb"]);
  });

  it("never counts what only reaches it through a room among what leans on it", () => {
    const reading = readHub(
      impact({
        reached: places({
          script: [
            place("path", {
              roles: ["checks"],
              through: [{ kind: "area", id: "hall", name: "Hall" }],
              devices: ["motion"],
              behind: 1,
              of: 4,
            }),
          ],
        }),
      }),
      overview(),
    );

    expect(reading.places).toBe(0);
    expect(reading.groups).toHaveLength(0);
    expect(reading.reached.map((row) => row.place.id)).toEqual(["path"]);
  });

  it("shows a place that names the hub and something behind it once, behind it", () => {
    const reading = readHub(
      impact(
        {
          uses: places({
            automation: [
              place("night", { roles: ["starts"], devices: ["lamp"] }),
            ],
          }),
        },
        {
          automation: [
            place("night", { device: true }),
            place("reboot", { device: true }),
          ],
        },
      ),
      overview(),
    );

    const rows = reading.groups.flatMap((group) => group.rows);
    expect(rows.map((row) => [row.place.id, row.namesHub])).toEqual([
      ["night", true],
    ]);
    expect(reading.hubOnly.map(({ place }) => place.id)).toEqual(["reboot"]);
    expect(reading.places).toBe(2);
  });

  it("never takes a place that reaches the hub only through a room as naming it", () => {
    const hallway = [{ kind: "area" as const, id: "hall", name: "Hall" }];
    const reading = readHub(
      impact(
        {
          uses: places({
            automation: [
              place("night", { roles: ["starts"], devices: ["lamp"] }),
            ],
          }),
        },
        {
          automation: [
            place("night", { through: hallway }),
            place("hall", { through: hallway }),
          ],
        },
      ),
      overview(),
    );

    const rows = reading.groups.flatMap((group) => group.rows);
    expect(rows.map((row) => [row.place.id, row.namesHub])).toEqual([
      ["night", false],
    ]);
    expect(reading.hubOnly).toEqual([]);
    expect(reading.reached.map((row) => row.place.id)).toEqual(["hall"]);
    expect(reading.places).toBe(1);
  });

  it("does not doubt a place it shows as reached through a room", () => {
    const hallway = [{ kind: "area" as const, id: "hall", name: "Hall" }];
    const reading = readHub(
      impact({}, { automation: [place("hall", { through: hallway })] }, [
        { kind: "automation", id: "hall", name: "Hall", unsure: ["template"] },
      ]),
      overview(),
    );

    expect(reading.reached.map((row) => row.place.id)).toEqual(["hall"]);
    expect(reading.unsure).toEqual([]);
  });

  it("counts a place that names the hub for sure, wherever it is shown", () => {
    const reading = readHub(
      impact(
        {
          reached: places({
            script: [
              place("path", {
                roles: ["checks"],
                through: [{ kind: "area", id: "hall", name: "Hall" }],
                devices: ["motion"],
                behind: 1,
                of: 4,
              }),
            ],
          }),
        },
        { script: [place("path", { entities: ["switch.stick_led"] })] },
      ),
      overview(),
    );

    expect(reading.reached.map((row) => [row.place.id, row.namesHub])).toEqual([
      ["path", true],
    ]);
    expect(reading.places).toBe(1);
  });

  it("does not count devices in no room yet as a room", () => {
    const home = overview();
    home.areas = home.areas.map((area) => ({ ...area, devices: [] }));
    const reading = readHub(impact(), home);

    expect(reading.behind).toBe(2);
    expect(reading.rooms).toBe(0);
  });

  it("does not doubt a place it shows, and keeps the doubts of the rest of the home", () => {
    const reading = readHub(
      impact(
        {
          uses: places({
            automation: [
              place("night", { roles: ["starts"], devices: ["lamp"] }),
            ],
          }),
        },
        {},
        [
          {
            kind: "automation",
            id: "night",
            name: "Night",
            unsure: ["template"],
          },
          {
            kind: "dashboard",
            id: "map",
            name: "Map",
            unsure: ["drawn_when_opened"],
          },
        ],
      ),
      overview(),
    );

    expect(reading.unsure.map((each) => each.name)).toEqual(["Map"]);
  });

  it("says what is not behind it by the hub it hangs on, or its network", () => {
    const reading = readHub(impact(), overview());

    expect(
      reading.elsewhere.map((each) => [
        each.hub?.name ?? each.network,
        each.devices,
      ]),
    ).toEqual([
      ["Bridge", 2],
      // The bridge itself and the TV: their own networks, no hub.
      ["Hue", 1],
      ["Google Cast", 1],
    ]);
    // The hub, what is behind it and a service are never counted here.
    expect(reading.home).toBe(6);
  });
});

describe("shareBand", () => {
  it("says the share in bands with fixed edges, the edge in the band above", () => {
    const home = 1000;
    let below = 0;
    for (const { below: edge, band } of SHARE_BANDS) {
      if (edge === Infinity) {
        expect(shareBand(home, home)).toBe(band);
        break;
      }
      // Just under the edge: this band. On the edge: the next one.
      expect(shareBand(Math.round(edge * home) - 1, home)).toBe(band);
      expect(shareBand(Math.round(below * home), home)).toBe(band);
      below = edge;
    }
    expect(shareBand(Math.round(0.1 * home), home)).toBe("part");
    expect(shareBand(Math.round(0.45 * home), home)).toBe("half");
  });

  it("says a few for an empty home, never a division by nothing", () => {
    expect(shareBand(0, 0)).toBe("few");
  });
});

describe("the picture's geometry", () => {
  it("draws the hub's line level from its icon, above its name", () => {
    // The icon, its name right under it, and the Behind card next to them.
    const icon = { top: 24, height: 72 };
    const nameTop = 104;
    const behind = { top: 24, height: 480 };

    const y = hubLineY(icon, behind, 24);
    expect(y).toBe(60);
    expect(y).toBeLessThan(nameTop);
    expect(y).toBeGreaterThanOrEqual(behind.top);
    expect(y).toBeLessThanOrEqual(behind.top + behind.height);
  });

  it("says which blocks are below the cut, and none once the last shows", () => {
    const blocks = [
      { top: 0, bottom: 100 },
      { top: 120, bottom: 220 },
      { top: 240, bottom: 340 },
      { top: 360, bottom: 460 },
    ];
    const atRest = { scale: 1, y: 0 };
    expect(blocksBelow(blocks, atRest, 250)).toEqual([2, 3]);

    // Pans just far enough to show the next one whole, room under it.
    const dy = panToNext(blocks[2]!, atRest, 250, 16);
    expect(dy).toBe(250 - 16 - 340);
    expect(blocksBelow(blocks, { scale: 1, y: dy }, 250)).toEqual([3]);

    const atEnd = { scale: 1, y: 250 - 16 - 460 };
    expect(blocksBelow(blocks, atEnd, 250)).toEqual([]);

    // A Behind card longer than every card is below the cut as well.
    expect(
      blocksBelow(
        [
          { top: 0, bottom: 120 },
          { top: 0, bottom: 700 },
        ],
        { scale: 12 / 13, y: 0 },
        293,
      ),
    ).toEqual([1]);
  });

  it("shows the top of a card taller than the box first, never past it", () => {
    // 517 px on screen, in a box of 448.
    const tall = { top: 168, bottom: 728 };
    const rest = { scale: 12 / 13, y: 0 };

    const first = panToNext(tall, rest, 448, 16);
    const top = rest.y + first + tall.top * rest.scale;
    expect(top).toBeCloseTo(16);

    // Its top in view, the next press goes on to its end.
    const then = { scale: rest.scale, y: first };
    const second = panToNext(tall, then, 448, 16);
    expect(then.y + second + tall.bottom * rest.scale).toBeCloseTo(448 - 16);
  });

  it("ends the box under a whole card, never through one", () => {
    const rest = { scale: 12 / 13, y: 0 };
    const at = (top: number, bottom: number) => ({ top, bottom });

    // The cards stand apart from the Behind card: a cut under the Behind
    // card would go through the second card, so it goes under the first.
    const cut = wholeCut(
      at(24, 440),
      [at(24, 300), at(324, 600)],
      rest,
      448,
      16,
    )!;
    expect(cut).toBeCloseTo(300 * (12 / 13) + 16);
    expect(cut).toBeLessThanOrEqual(324 * (12 / 13));

    // A cut that would leave much of the box empty is no cut: the box keeps
    // its room and More below leads on.
    expect(
      wholeCut(at(24, 520), [at(24, 144), at(168, 528)], rest, 448, 16),
    ).toBeUndefined();

    // When the cards line up with it, the Behind card stays whole too.
    expect(
      wholeCut(at(24, 280), [at(24, 300), at(324, 600)], rest, 448, 16),
    ).toBeCloseTo(300 * (12 / 13) + 16);
  });

  it("leaves about a row empty for a clean cut, never half the box", () => {
    const rest = { scale: 1, y: 0 };
    // Rows of 130, 17 apart, and a column beside them that lines up with
    // nothing but the first three: the only clean cut is under those.
    const rows = Array.from({ length: 8 }, (_, index) => ({
      top: index * 147,
      bottom: index * 147 + 130,
    }));
    const column = { top: 441, bottom: 1400 };
    const blocks = [...rows, column];

    // Halfway down a box of 800: no cut.
    expect(restingHeight(1400, blocks, rest, 800, 10)).toBe(800);
    expect(restingHeight(1400, blocks, rest, 590, 10)).toBe(424 + 10);
    // Without the column, the row that does not fit is all it costs.
    expect(restingHeight(1400, rows, rest, 994, 10)).toBe(865 + 10);

    // A row that ends right at the edge shows whole: nothing is hidden.
    expect(restingHeight(1400, rows, rest, 868, 10)).toBe(868);
  });

  it("pans for all the room, or to the cut for what only the cut hides", () => {
    const rest = { scale: 1, y: 0 };
    const pan = (bottom: number) =>
      panPastCut(
        (height) => panToNext({ top: bottom - 100, bottom }, rest, height, 10),
        600,
        450,
      );

    expect(pan(700)).toBe(600 - 10 - 700);
    // In the room already, under the cut: never a press that does nothing.
    expect(pan(560)).toBe(450 - 10 - 560);
  });

  it("says when the edge goes through a block, its flags too", () => {
    const rest = { scale: 1, y: 0 };
    const blocks = [
      { top: 0, bottom: 100 },
      { top: 120, bottom: 220, rise: 9 },
    ];

    expect(cutsThrough(blocks, rest, 50)).toBe(true);
    expect(cutsThrough(blocks, rest, 105)).toBe(false);
    expect(cutsThrough(blocks, rest, 115)).toBe(true);
    expect(cutsThrough(blocks, rest, 220)).toBe(false);
  });

  it("keeps what rises above the next room out of the cut, at rest and after More below", () => {
    // Rooms in a column, 12 apart. The third has flags 9 over its top: room
    // of 10 under the second would show 7 of them.
    const blocks = [
      { top: 0, bottom: 100 },
      { top: 112, bottom: 212 },
      { top: 224, bottom: 324, rise: 9 },
      { top: 336, bottom: 436, rise: 9 },
    ];
    const atRest = { scale: 1, y: 0 };

    const cut = restingHeight(436, blocks, atRest, 300, 10);
    expect(cut).toBeGreaterThan(212);
    expect(cut).toBeLessThanOrEqual(224 - 9);
    expect(roomUnder(blocks[1]!, blocks, atRest, 10)).toBe(224 - 9 - 212 - 1);

    // More below shows the third room, and stops over the flags of the
    // fourth, not 10 under the third.
    const dy = panToNext(
      blocks[2]!,
      atRest,
      cut,
      roomUnder(blocks[2]!, blocks, atRest, 10),
    );
    expect(dy + 324).toBeLessThanOrEqual(cut);
    expect(dy + 336 - 9).toBeGreaterThanOrEqual(cut);

    // Without anything that rises, the room is what was asked.
    const plain = blocks.map(({ top, bottom }) => ({ top, bottom }));
    expect(roomUnder(plain[1]!, plain, atRest, 10)).toBe(10);
    expect(restingHeight(436, plain, atRest, 300, 10)).toBe(222);
  });

  it("pages to the whole row, also when No room yet is shorter than the room beside it", () => {
    // A room, then the outside row: No room yet 80 tall beside a garden of
    // 100. By where they end, No room yet comes first.
    const room = { top: 0, bottom: 100 };
    const corner = { top: 112, bottom: 192 };
    const garden = { top: 112, bottom: 212, rise: 9 };
    const blocks = [room, corner, garden];
    const atRest = { scale: 1, y: 0 };
    const box = 150;

    const row = rowOf(corner, blocks, box - 20);
    expect(row).toEqual({ top: 112, bottom: 212, rise: 9 });
    const dy = panToNext(row, atRest, box, roomUnder(row, blocks, atRest, 10));
    // The garden shows whole, not only No room yet.
    expect(dy + garden.bottom).toBeLessThanOrEqual(box);
    expect(dy + garden.top - 9).toBeGreaterThanOrEqual(0);

    // A block alone in its row is its own row.
    expect(rowOf(room, blocks, box - 20)).toEqual({ ...room, rise: undefined });
  });

  it("gives each room its own turn beside a column that runs past several storeys", () => {
    // No room yet beside the house in an automation's picture: a column
    // from the top floor down past the ground floor, rooms of 100 beside it.
    const column = { top: 0, bottom: 600 };
    const top = { top: 0, bottom: 100 };
    const middle = { top: 200, bottom: 300 };
    const bottom = { top: 400, bottom: 500 };
    const blocks = [top, middle, bottom, column];
    const atRest = { scale: 1, y: 0 };
    const box = 250;

    // Only what starts where it starts shares its row: never the column
    // for a room lower down.
    expect(rowOf(middle, blocks, box - 20)).toEqual({
      ...middle,
      rise: undefined,
    });
    // Also not where the column would fit: it is no row of the middle room.
    expect(rowOf(middle, blocks, 1000)).toEqual({ ...middle, rise: undefined });
    // Nor for the room it starts beside, when the two do not fit the box.
    expect(rowOf(top, blocks, box - 20)).toEqual(top);

    // So More below goes to the middle room, and shows it whole.
    const dy = panToNext(
      rowOf(middle, blocks, box - 20),
      atRest,
      box,
      roomUnder(middle, blocks, atRest, 10),
    );
    expect(dy + middle.top).toBeGreaterThanOrEqual(0);
    expect(dy + middle.bottom).toBeLessThanOrEqual(box);
  });

  it("keeps the flags of a room taller than the box in view over its top", () => {
    // Two flagged rooms 12 apart; the second is taller than the box.
    const blocks = [
      { top: 0, bottom: 100, rise: 9 },
      { top: 112, bottom: 712, rise: 9 },
      { top: 724, bottom: 824, rise: 9 },
    ];
    const atRest = { scale: 1, y: 0 };
    const box = 400;
    const tall = rowOf(blocks[1]!, blocks, box - 20);
    const under = roomUnder(tall, blocks, atRest, 10);
    // Under it, only 2 before the flags of the next room.
    expect(under).toBe(724 - 9 - 712 - 1);

    // Its top first, its flags whole under the top of the box.
    const dy = panToNext(tall, atRest, box, under, 10 + 9);
    expect(dy + 112 - 9).toBeGreaterThanOrEqual(0);
    expect(dy + 112 - 9).toBeLessThanOrEqual(10);
    // At a zoom that leaves its top a hair under where it went, the next
    // press still goes on to its end, never moves by nothing.
    const scale = 12 / 13;
    const above = 10 + 9 * scale;
    const there = { scale, y: above + 1e-9 - 112 * scale };
    const onwards = panToNext(tall, there, box, under, above);
    expect(onwards).toBeCloseTo(box - under - (there.y + 712 * scale));
    expect(onwards).toBeLessThan(-100);

    // With the room under it as the room over it, they were cut.
    expect(panToNext(tall, atRest, box, under) + 112 - 9).toBeLessThan(0);
  });

  it("cuts nothing when the whole picture fits, and counts an empty floor it hides", () => {
    const rest = { scale: 1, y: 100 };
    const at = (top: number, bottom: number) => ({ top, bottom });
    // The ground floor, the first floor, and an empty basement under them,
    // in a picture 760 tall: roof on top, the ground line at the bottom.
    const floors = [at(200, 380), at(400, 580), at(600, 700)];

    // Fits: the box keeps all the room, nothing cut, nothing below.
    expect(restingHeight(760, floors, rest, 900, 10)).toBe(900);
    expect(blocksBelow(floors, rest, 900)).toEqual([]);

    // Only the ground line does not fit: cut under the basement, whole.
    expect(restingHeight(760, floors, rest, 820, 10)).toBe(810);
    expect(blocksBelow(floors, rest, 810)).toEqual([]);

    // The basement does not fit: cut under the first floor, and the empty
    // basement is what More below counts.
    const cut = restingHeight(760, floors, rest, 760, 10);
    expect(cut).toBe(690);
    expect(blocksBelow(floors, rest, cut)).toEqual([2]);
  });

  // Every lens rests its picture by this rule, see `XrayPicture`. On a
  // phone whose bars reach low, the first room may miss the cut by a few
  // pixels: then the box keeps its room, the roof and the room in view,
  // never a cut under nothing. Each lens's first block, as it draws one.
  it.each([
    ["Rooms", { top: 128, bottom: 290 }],
    ["What uses it", { top: 128, bottom: 300, rise: 9 }],
    ["Energy", { top: 128, bottom: 284 }],
    ["Problems", { top: 128, bottom: 296, rise: 9 }],
    ["Connections", { top: 128, bottom: 273 }],
  ])(
    "keeps the room of %s when its first room misses the cut",
    (_lens, first) => {
      // The bars end 374 down a box 649 tall: the first room ends a few
      // pixels short of fitting with its room under it.
      const rest = { scale: 1, y: 374 };
      const room = 374 + first.bottom + 2;
      const blocks = [
        first,
        { top: first.bottom + 37, bottom: first.bottom + 182 },
      ];

      const cut = restingHeight(4200, blocks, rest, room, 10);

      expect(cut).toBe(room);
      expect(blocksBelow(blocks, rest, cut)).toEqual([1]);
    },
  );

  it("draws what names the hub itself from the hub, over the Behind card", () => {
    const hub = { left: 40, right: 112, top: 24, height: 72 };
    const behind = { left: 160, right: 480, top: 24, height: 400 };
    const card = { left: 576, right: 960, top: 24, height: 108 };

    const { path, overY } = hubOnlyLine(hub, behind, card, 12);
    expect(overY).toBeLessThan(behind.top);
    expect(path.startsWith("M 76 24")).toBe(true);
    expect(path.endsWith(`${card.left} 78`)).toBe(true);
  });
});

describe("tabbing to something in a room", () => {
  const at = { scale: 1, x: 24, y: 0 };
  const box = { width: 400, height: 300 };

  it("pans to the whole row of a room that fits the box", () => {
    const room = { x: 0, width: 200, top: 400, bottom: 500 };
    const chip = { x: 10, y: 450, width: 20, height: 20 };

    const { dy } = revealCard(chip, room, [room], at, box, 10);

    // Its end over the cut, with the room kept under it.
    expect(dy).toBe(300 - 10 - 500);
  });

  it("brings a room above the view down under what floats over the top", () => {
    const room = { x: 0, width: 200, top: 40, bottom: 140, rise: 9 };
    const chip = { x: 10, y: 60, width: 20, height: 20 };

    // Its flags just under a bar 120 pixels tall, not under the bar.
    const { dy } = revealCard(chip, room, [room], at, box, 10, 120);
    expect(at.y + (room.top - 9) + dy).toBe(120);
  });

  it("leaves out of the row what would push the room under what floats over the top", () => {
    const room = { x: 0, width: 150, top: 400, bottom: 500 };
    const taller = { x: 160, width: 150, top: 400, bottom: 650 };
    const chip = { x: 10, y: 420, width: 20, height: 20 };

    // Under a bar 120 pixels tall the row does not fit: the room alone.
    const { dy } = revealCard(chip, room, [room, taller], at, box, 10, 120);
    expect(at.y + room.top + dy).toBeGreaterThanOrEqual(120);
    expect(at.y + room.bottom + dy).toBeLessThanOrEqual(300);
  });

  it("pans only to the chip in a room taller than the box", () => {
    const tall = { x: 0, width: 200, top: 10, bottom: 900 };
    // In view already, near the top of the tall room: nothing moves.
    const shown = { x: 10, y: 100, width: 20, height: 20 };
    expect(revealCard(shown, tall, [tall], at, box, 10)).toEqual({
      dx: 0,
      dy: 0,
    });

    // Under the cut: just far enough to show it, not the end of the room.
    const under = { x: 10, y: 400, width: 20, height: 20 };
    expect(revealCard(under, tall, [tall], at, box, 10).dy).toBe(
      300 - FIT_MARGIN - 420,
    );
  });

  it("pans only to the chip in a room wider than the box", () => {
    const wide = { x: 0, width: 900, top: 10, bottom: 100 };
    const chip = { x: 600, y: 40, width: 20, height: 20 };

    expect(revealCard(chip, wide, [wide], at, box, 10).dx).toBe(
      400 - FIT_MARGIN - (24 + 620),
    );
  });
});

describe("a twin behind the hub", () => {
  it("is drawn as what its twin says it is, under its own name", () => {
    // The motion sensor says nothing of what it is; its twin does.
    const home = overview();
    const twinned: XrayOverview = {
      ...home,
      devices: [
        ...home.devices,
        device("motion_twin", {
          integration: "mqtt",
          twin_of: "motion",
          domain: "binary_sensor",
          device_class: "motion",
        }),
      ],
    };

    const reading = readHub(impact(), twinned);

    const behind = reading.floors.flatMap((floor) =>
      floor.rooms.flatMap((room) => room.devices),
    );
    expect(behind.find((each) => each.id === "motion")).toMatchObject({
      name: "Motion",
      domain: "binary_sensor",
      device_class: "motion",
    });
    expect(reading.behind).toBe(2);
  });
});
