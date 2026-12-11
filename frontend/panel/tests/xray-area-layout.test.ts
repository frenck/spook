/**
 * X-ray inside a room: what is drawn, and where. Plain functions, so the
 * same room must give the same picture, every time.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { XrayArea, XrayLink } from "@spook/shared/websocket/xray-area";
import { describe, expect, it } from "vitest";
import {
  GROUPS,
  groupOf,
  layoutRoom,
  readRoom,
  type Box,
  type RoomLayout,
} from "../src/xray-area";
import { doorWords, roomNames } from "../src/xray-area-words";
import { xrayOverview } from "./home-assistant";
import { areaAnswer, areaDevice } from "./xray-area-fixtures";

const through = (
  from: string,
  to: string,
  outside: string,
  area: string | null,
): XrayLink => ({
  kind: "through",
  from,
  to,
  outside,
  outside_area: area,
});

/** A living room: lights behind a bridge, a sensor on a coordinator elsewhere. */
const livingRoom = (): XrayArea =>
  areaAnswer({
    devices: [
      areaDevice("bridge", {
        name: "Hue Bridge",
        kind: "hub",
        domain: "light",
        integration: "hue",
      }),
      areaDevice("ceiling", {
        name: "Ceiling light",
        domain: "light",
        hub: "bridge",
      }),
      areaDevice("floor", {
        name: "Floor lamp",
        domain: "light",
        hub: "bridge",
      }),
      areaDevice("tv", {
        name: "TV",
        domain: "media_player",
        same_as: ["tv-cast"],
        entities: [
          {
            entity_id: "media_player.tv",
            name: "TV",
            domain: "media_player",
            icon: null,
          },
        ],
      }),
      areaDevice("tv-cast", {
        name: "TV",
        domain: "media_player",
        integration: "cast",
        integration_name: "Google Cast",
        same_as: ["tv"],
        twin_of: "tv",
        battery: 15,
        battery_low: true,
        entities: [
          {
            entity_id: "media_player.tv",
            name: "TV",
            domain: "media_player",
            icon: null,
          },
          {
            entity_id: "media_player.tv_cast",
            name: "TV cast",
            domain: "media_player",
            icon: null,
          },
        ],
      }),
      areaDevice("climate", {
        name: "Climate sensor",
        domain: "sensor",
        hub: "coordinator",
        battery: 12,
        battery_low: true,
      }),
      areaDevice("plant", {
        name: "Plant sensor",
        domain: "sensor",
        state: "unavailable",
      }),
      areaDevice("weather", { name: "Forecast", kind: "service" }),
    ],
    links: [
      through("climate", "coordinator", "coordinator", "utility"),
      through("kitchen-1", "bridge", "kitchen-1", "kitchen"),
      through("kitchen-2", "bridge", "kitchen-2", "kitchen"),
      through("orphan", "bridge", "orphan", null),
    ],
    others: {
      coordinator: { name: "Zigbee coordinator", area: "utility" },
      "kitchen-1": { name: "Spot one", area: "kitchen" },
      "kitchen-2": { name: "Spot two", area: "kitchen" },
      orphan: { name: "Lost bulb", area: null },
    },
  });

const overview = () =>
  xrayOverview({
    areas: [
      {
        id: "kitchen",
        name: "Kitchen",
        floor: "ground",
        icon: null,
        outside: false,
        outside_from: null,
        devices: [],
      },
      {
        id: "living",
        name: "Living room",
        floor: "ground",
        icon: null,
        outside: false,
        outside_from: null,
        devices: [],
      },
      {
        id: "utility",
        name: "Utility room",
        floor: "ground",
        icon: null,
        outside: false,
        outside_from: null,
        devices: [],
      },
    ],
  });

const words = () => "A sentence of average length about what goes through.";

const overlaps = (first: Box, second: Box) =>
  first.x < second.x + second.width &&
  second.x < first.x + first.width &&
  first.y < second.y + second.height &&
  second.y < first.y + first.height;

/** A layout without its Map, to compare two of them. */
const plain = (layout: RoomLayout) => ({
  ...layout,
  tiles: [...layout.tiles].sort(([first], [second]) =>
    first.localeCompare(second),
  ),
});

describe("the groups", () => {
  it("puts a device in the group of its main domain, and a hub with the hubs", () => {
    expect(groupOf({ kind: "device", domain: "light" })).toBe("lights");
    expect(groupOf({ kind: "device", domain: "binary_sensor" })).toBe(
      "sensors",
    );
    // A bridge with a light of its own is still the hub the others need.
    expect(groupOf({ kind: "hub", domain: "light" })).toBe("hubs");
    expect(groupOf({ kind: "device", domain: null })).toBe("other");
    expect(groupOf({ kind: "device", domain: "number" })).toBe("other");
  });

  it("has a group of its own for every domain the backend calls what a device is", () => {
    // The premise: the backend picks a device's domain from this list
    // first. Each of them is something people recognise, so none should end
    // up in Other.
    const python = readFileSync(
      resolve(
        import.meta.dirname,
        "../../../custom_components/spook/xray/model.py",
      ),
      "utf8",
    );
    const block = /_DOMAIN_PREFERENCE: Final = \(([^)]*)\)/.exec(python)?.[1];
    const domains = [...(block ?? "").matchAll(/"([a-z_]+)"/g)].map(
      ([, domain]) => domain!,
    );
    expect(domains.length).toBeGreaterThan(10);
    for (const domain of domains) {
      expect(groupOf({ kind: "device", domain }), domain).not.toBe("other");
    }
  });

  it("draws the groups in one fixed order, and only the ones with devices", () => {
    const room = readRoom(livingRoom(), overview());
    expect(room.groups.map((group) => group.key)).toEqual([
      "lights",
      "media",
      "sensors",
      "hubs",
    ]);
    expect(room.groups.map((group) => GROUPS.indexOf(group.key))).toEqual(
      [...room.groups.map((group) => GROUPS.indexOf(group.key))].sort(
        (first, second) => first - second,
      ),
    );
  });

  it("orders the devices of a group by name", () => {
    const room = readRoom(livingRoom(), overview());
    const lights = room.groups.find((group) => group.key === "lights");
    expect(lights?.devices.map((device) => device.name)).toEqual([
      "Ceiling light",
      "Floor lamp",
    ]);
  });
});

describe("the tiles", () => {
  it("draws a twin once, with what every twin knows", () => {
    const room = readRoom(livingRoom(), overview());
    const tvs = room.groups.flatMap((group) =>
      group.devices.filter((device) => device.name === "TV"),
    );
    expect(tvs).toHaveLength(1);

    const [tv] = tvs;
    expect(tv?.id).toBe("tv");
    expect(tv?.integrations).toBe(2);
    // The twin's battery is the thing's battery.
    expect(tv?.mark).toBe("low");
    expect(tv?.battery).toBe(15);
    // Its entities once each, from both twins.
    expect(tv?.entities.map((entity) => entity.entity_id)).toEqual([
      "media_player.tv",
      "media_player.tv_cast",
    ]);
    expect(room.tileOf.get("tv-cast")).toBe(tv);
    expect(room.twins).toEqual([tv]);
  });

  it("leaves a twin to the room of the device that stands for it", () => {
    const room = readRoom(
      areaAnswer({
        devices: [
          areaDevice("cast", {
            name: "TV",
            twin_of: "tv-elsewhere",
            same_as: ["tv-elsewhere"],
          }),
        ],
      }),
    );
    expect(room.count).toBe(0);
    expect(room.groups).toEqual([]);
  });

  it("hears the battery of a twin in another room", () => {
    // Both have a room of their own: the TV leads here, its twin is drawn
    // nowhere here, and only the twin says how its battery is doing.
    const answer = areaAnswer({
      devices: [
        areaDevice("tv", {
          name: "TV",
          domain: "media_player",
          same_as: ["tv-cast"],
        }),
      ],
    });
    const room = readRoom(
      answer,
      xrayOverview({
        devices: [
          answer.devices[0]!,
          areaDevice("tv-cast", {
            name: "TV",
            same_as: ["tv"],
            twin_of: "tv",
            battery: 9,
            battery_low: true,
          }),
        ],
      }),
    );
    const tv = room.tileOf.get("tv");
    expect(tv?.low).toBe(true);
    expect(tv?.mark).toBe("low");
    expect(tv?.battery).toBe(9);
    // Its entities stay the ones in this room.
    expect(tv?.twins).toEqual([]);
  });

  it("reads a switched off leader by what its twin does, as the whole home does", () => {
    // The leader is disabled, its twin is not reachable: the thing is not
    // reachable, on this page and on the whole home alike.
    const answer = areaAnswer({
      devices: [
        areaDevice("plug", {
          name: "Plug",
          state: "disabled",
          same_as: ["plug-router"],
        }),
        areaDevice("plug-router", {
          name: "Plug",
          state: "unavailable",
          same_as: ["plug"],
          twin_of: "plug",
        }),
      ],
    });
    const room = readRoom(answer, xrayOverview({ devices: answer.devices }));
    expect(room.tileOf.get("plug")?.mark).toBe("unreachable");
  });

  it("reads a switched off leader by its twin in another room", () => {
    const answer = areaAnswer({
      devices: [
        areaDevice("plug", {
          name: "Plug",
          state: "disabled",
          same_as: ["plug-router"],
        }),
      ],
    });
    const room = readRoom(
      answer,
      xrayOverview({
        devices: [
          answer.devices[0]!,
          areaDevice("plug-router", {
            name: "Plug",
            same_as: ["plug"],
            twin_of: "plug",
          }),
        ],
      }),
    );
    expect(room.tileOf.get("plug")?.mark).toBe("device");
  });

  it("draws a thing as a hub when one of its twins here is the hub", () => {
    // The twin that is not the hub stands for the thing.
    const room = readRoom(
      areaAnswer({
        devices: [
          areaDevice("bridge", {
            name: "Bridge",
            domain: "light",
            same_as: ["bridge-hub"],
          }),
          areaDevice("bridge-hub", {
            name: "Bridge",
            kind: "hub",
            same_as: ["bridge"],
            twin_of: "bridge",
          }),
          areaDevice("lamp", {
            name: "Lamp",
            domain: "light",
            hub: "bridge-hub",
          }),
        ],
        links: [through("spot", "bridge-hub", "spot", "kitchen")],
        others: { spot: { name: "Spot", area: "kitchen" } },
      }),
      overview(),
    );
    const bridge = room.tileOf.get("bridge");
    expect(bridge?.kind).toBe("hub");
    expect(bridge?.group).toBe("hubs");
    expect(bridge?.mark).toBe("hub");
    // The lamp here and the spot in the kitchen.
    expect(bridge?.behind).toBe(2);
  });

  it("leaves services out, and counts them apart", () => {
    const room = readRoom(livingRoom(), overview());
    expect(room.count).toBe(6);
    expect(room.services.map((device) => device.id)).toEqual(["weather"]);
  });

  it("marks what a device is doing, and counts what connects through a hub", () => {
    const room = readRoom(livingRoom(), overview());
    const tile = (id: string) => room.tileOf.get(id);
    expect(tile("plant")?.mark).toBe("unreachable");
    expect(tile("climate")?.mark).toBe("low");
    expect(tile("ceiling")?.mark).toBe("device");
    expect(tile("bridge")?.mark).toBe("hub");
    // Two lights here, two in the kitchen, one in no room.
    expect(tile("bridge")?.behind).toBe(5);
  });
});

describe("the doors", () => {
  it("has one door per other room a link goes to, No room yet last", () => {
    const room = readRoom(livingRoom(), overview());
    expect(room.doors.map((door) => door.area)).toEqual([
      "kitchen",
      "utility",
      null,
    ]);
  });

  it("has no door without a link that leaves the room", () => {
    const answer = livingRoom();
    answer.links = [];
    expect(readRoom(answer, overview()).doors).toEqual([]);
  });

  it("says in one sentence what goes through the same hub", () => {
    const answer = livingRoom();
    const room = readRoom(answer, overview());
    const t = (key: string, values?: Record<string, unknown>) =>
      `${key} ${JSON.stringify(values)}`;
    const names = roomNames(answer, overview(), t);
    const [kitchen, utility, noRoom] = room.doors.map((door) =>
      doorWords(door, names, t),
    );

    expect(kitchen).toBe(
      'xray.room.door.there_through_many {"device":"Spot one","count":2,"hub":"Hue Bridge"}',
    );
    expect(utility).toBe(
      'xray.room.door.here_through_one {"device":"Climate sensor","count":1,"hub":"Zigbee coordinator"}',
    );
    expect(noRoom).toBe(
      'xray.room.door.there_through_one {"device":"Lost bulb","count":1,"hub":"Hue Bridge"}',
    );
    expect(names.area(null)).toBe("xray.room.door.no_room undefined");
  });

  it("knows which devices here go through a door", () => {
    const room = readRoom(livingRoom(), overview());
    expect(room.doors.map((door) => door.inside)).toEqual([
      ["bridge"],
      ["climate"],
      ["bridge"],
    ]);
  });
});

describe("the picture", () => {
  it("draws the same room the same way, whatever order the answer has", () => {
    const answer = livingRoom();
    const shuffled = {
      ...answer,
      devices: [...answer.devices].reverse(),
      links: [...answer.links].reverse(),
    };

    const first = layoutRoom(readRoom(answer, overview()), words);
    const again = layoutRoom(readRoom(answer, overview()), words);
    const other = layoutRoom(readRoom(shuffled, overview()), words);
    expect(plain(again)).toEqual(plain(first));
    expect(plain(other)).toEqual(plain(first));
  });

  it("keeps groups, tiles and doors apart", () => {
    const layout = layoutRoom(readRoom(livingRoom(), overview()), words);

    for (const [index, group] of layout.groups.entries()) {
      // Every group inside the room, and no two on top of each other.
      expect(group.x).toBeGreaterThanOrEqual(layout.room.x);
      expect(group.x + group.width).toBeLessThanOrEqual(
        layout.room.x + layout.room.width,
      );
      expect(group.y + group.height).toBeLessThanOrEqual(
        layout.room.y + layout.room.height,
      );
      for (const other of layout.groups.slice(index + 1)) {
        expect(overlaps(group, other)).toBe(false);
      }
      // Its tiles inside it.
      for (const tile of group.tiles) {
        expect(tile.x).toBeGreaterThan(group.x);
        expect(tile.x).toBeLessThan(group.x + group.width);
        expect(tile.y).toBeGreaterThan(group.y);
        expect(tile.y).toBeLessThan(group.y + group.height);
      }
    }

    // The doors beside the room, one under the other.
    for (const [index, door] of layout.doors.entries()) {
      expect(door.x).toBeGreaterThan(layout.room.x + layout.room.width);
      expect(door.x + door.width).toBeLessThanOrEqual(layout.width);
      for (const other of layout.doors.slice(index + 1)) {
        expect(overlaps(door, other)).toBe(false);
      }
    }
  });

  it("wraps the groups once a row is full", () => {
    const answer = areaAnswer({
      devices: GROUPS.filter((key) => key !== "hubs").flatMap((key, index) =>
        [1, 2, 3].map((number) =>
          areaDevice(`${key}-${number}`, {
            domain:
              {
                lights: "light",
                media: "media_player",
                climate: "climate",
                covers: "cover",
                security: "lock",
                appliances: "vacuum",
                switches: "switch",
                sensors: "sensor",
                other: null,
              }[key as Exclude<typeof key, "hubs">] ?? null,
            name: `${index} ${number}`,
          }),
        ),
      ),
    });
    const layout = layoutRoom(readRoom(answer), words);
    const rows = new Set(layout.groups.map((group) => group.y));
    expect(rows.size).toBeGreaterThan(1);
    // Every row exactly as wide as the room.
    for (const y of rows) {
      const row = layout.groups.filter((group) => group.y === y);
      const last = row[row.length - 1]!;
      expect(last.x + last.width).toBeCloseTo(
        layout.room.x + layout.room.width - 22,
      );
    }
  });

  it("opens a device below the groups, and moves nothing else", () => {
    const room = readRoom(livingRoom(), overview());
    const closed = layoutRoom(room, words);
    const open = layoutRoom(room, words, "tv-cast");

    expect(open.groups).toEqual(closed.groups);
    expect(open.doors.map((door) => [door.x, door.y])).toEqual(
      closed.doors.map((door) => [door.x, door.y]),
    );
    expect(open.open?.entities.map((entity) => entity.entity_id)).toEqual([
      "media_player.tv",
      "media_player.tv_cast",
    ]);
    expect(open.open!.y).toBeGreaterThanOrEqual(
      Math.max(...closed.groups.map((group) => group.y + group.height)),
    );
    expect(open.room.height).toBeGreaterThan(closed.room.height);
    // The TV links nowhere out of the room.
    expect(open.lines).toEqual([]);
  });

  it("keeps the picture its size when a device opens", () => {
    // A picture that grows makes the view fit it again: every tile would
    // jump on a select. No doors, so the room is the tallest thing.
    const room = readRoom(
      { ...livingRoom(), links: [], others: {} },
      overview(),
    );
    expect(room.doors).toEqual([]);
    const closed = layoutRoom(room, words);
    for (const id of room.tileOf.keys()) {
      const open = layoutRoom(room, words, id);
      expect([open.width, open.height], id).toEqual([
        closed.width,
        closed.height,
      ]);
    }
  });

  it("makes room for a lens's words over the open device, entities or not", () => {
    const room = readRoom(
      { ...livingRoom(), links: [], others: {} },
      overview(),
    );
    const plain = layoutRoom(room, words, "tv-cast");
    const said = layoutRoom(room, words, "tv-cast", undefined, 80);
    // The words and their head stand in for the chips' head.
    expect(said.open!.height - plain.open!.height).toBe(80 - 30);

    // Without entities a device opens too, for the words alone.
    expect(layoutRoom(room, words, "bridge").open).toBeUndefined();
    expect(layoutRoom(room, words, "bridge", undefined, 80).open).toMatchObject(
      { entities: [], height: 80 + 12 - 8 },
    );

    // Still the same size whichever device is open.
    const closed = layoutRoom(room, words, undefined, undefined, 80);
    for (const id of room.tileOf.keys()) {
      const open = layoutRoom(room, words, id, undefined, 80);
      expect([open.width, open.height], id).toEqual([
        closed.width,
        closed.height,
      ]);
    }
  });

  it("draws a line from an open device to every door it goes through", () => {
    const room = readRoom(livingRoom(), overview());
    const layout = layoutRoom(room, words, "bridge");
    // The bridge has no entities of its own: no row for them, two doors.
    expect(layout.open).toBeUndefined();
    expect(layout.lines.map((line) => line.kind)).toEqual(["door", "door"]);
  });

  it("runs a door's line between the groups, through no other tile", () => {
    const room = readRoom(livingRoom(), overview());
    for (const id of ["climate", "bridge"]) {
      const layout = layoutRoom(room, words, id);
      const open = layout.tiles.get(id)!;
      expect(layout.lines.length).toBeGreaterThan(0);
      for (const line of layout.lines) {
        // Up or down from the tile, then along at one height to the room's
        // edge: that height is clear of every tile it passes.
        const along = Number(
          /Q[\d.]+ [\d.]+ [\d.]+ ([\d.]+)H/.exec(line.d)?.[1],
        );
        expect(Number.isFinite(along)).toBe(true);
        for (const tile of layout.tiles.values()) {
          if (tile === open || tile.x < open.x) {
            continue;
          }
          // A tile reaches from its box's top to under its second line.
          expect(
            along < tile.y - 30 || along > tile.y + 62,
            tile.device.id,
          ).toBe(true);
        }
      }
    }
  });

  it("runs a door's line through no other tile, from any row", () => {
    // Nine sensors: three rows, the middle one with tiles above and below.
    const ids = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9"];
    const room = readRoom(
      areaAnswer({
        devices: ids.map((id) => areaDevice(id, { domain: "sensor" })),
        links: ids.map((id) =>
          through(id, "coordinator", "coordinator", "utility"),
        ),
        others: {
          coordinator: { name: "Zigbee coordinator", area: "utility" },
        },
      }),
      overview(),
    );
    expect(
      new Set(room.groups[0]!.devices.map((device) => device.id)).size,
    ).toBe(9);

    for (const id of ids) {
      const layout = layoutRoom(room, words, id);
      const open = layout.tiles.get(id)!;
      const [line] = layout.lines;
      expect(line, id).toBeDefined();

      // The straight stretches of the line: where it runs.
      const stretches: { x1: number; y1: number; x2: number; y2: number }[] =
        [];
      let x = 0;
      let y = 0;
      for (const [, command, rest] of line!.d.matchAll(
        /([MVHQC])([^MVHQC]*)/g,
      )) {
        const numbers = rest!.trim().split(/[ ,]+/).map(Number);
        if (command === "V" || command === "H") {
          const next = numbers[0]!;
          const [x2, y2] = command === "V" ? [x, next] : [next, y];
          stretches.push({ x1: x, y1: y, x2, y2 });
          [x, y] = [x2, y2];
        } else {
          [x, y] = numbers.slice(-2) as [number, number];
        }
      }

      for (const tile of layout.tiles.values()) {
        if (tile === open) {
          continue;
        }
        // A tile: its box and its name in two lines under it.
        const tileBox = {
          x: tile.x - 54,
          y: tile.y - 30,
          width: 108,
          height: 92,
        };
        for (const stretch of stretches) {
          const stretchBox = {
            x: Math.min(stretch.x1, stretch.x2),
            y: Math.min(stretch.y1, stretch.y2),
            width: Math.abs(stretch.x2 - stretch.x1) || 0.01,
            height: Math.abs(stretch.y2 - stretch.y1) || 0.01,
          };
          expect(
            overlaps(stretchBox, tileBox),
            `${id} crosses ${tile.device.id}`,
          ).toBe(false);
        }
      }
    }
  });

  it("puts the entities without their device in a row of their own", () => {
    const answer = livingRoom();
    answer.entities = [
      {
        entity_id: "input_boolean.guests",
        name: "Guests",
        domain: "input_boolean",
        icon: null,
      },
    ];
    const layout = layoutRoom(readRoom(answer, overview()), words);
    expect(layout.loose?.entities.map((entity) => entity.entity_id)).toEqual([
      "input_boolean.guests",
    ]);
    for (const group of layout.groups) {
      expect(overlaps(group, layout.loose!)).toBe(false);
    }
  });
});
