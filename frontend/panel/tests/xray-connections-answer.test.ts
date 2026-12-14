/**
 * What `spook/xray/connections` answers, read back into what the lens
 * draws: on every case of `tests/xray/connections/xray_connections_cases.json`, the
 * backend's cases, a floor or room that is there reads back, and one that
 * is gone reads as nothing to draw.
 *
 * The cases started as what the panel's own readers made of each home,
 * before the backend took over: its tests hold it to every one.
 */
import type { XrayConnections } from "@spook/shared/websocket/xray-connections";
import { describe, expect, it } from "vitest";
import { readHome } from "../src/xray";
import type { ConnectedDevice } from "../src/xray-connections";
import {
  connectionsFromAnswer,
  floorFromAnswer,
  roomFromAnswer,
  onOrBehind,
  passesOnRouter,
} from "../src/xray-connections-answer";
import { loadCases } from "./connections-cases";
import { xrayOverview } from "./home-assistant";

const CASES = loadCases();

/** How the lens carries a device of the answer: every field it draws by. */
const carried = (row: XrayConnections["devices"][number]) => ({
  way: row.way,
  radio: row.radio ?? undefined,
  hub: row.hub ?? undefined,
  passesOn: row.passes_on,
  strength: row.strength ?? undefined,
  measured: row.measured ?? undefined,
  sleeps: row.sleeps,
  says: row.says ?? undefined,
});

/** Every device here, as the lens has it, field by field. */
const expectCarried = (
  answer: XrayConnections,
  devices: Map<string, ConnectedDevice>,
) => {
  for (const row of answer.devices.filter((device) => device.here)) {
    const { way, radio, hub, passesOn, strength, measured, sleeps, says } =
      devices.get(row.id)!;
    expect({
      way,
      radio,
      hub,
      passesOn,
      strength,
      measured,
      sleeps,
      says,
    }).toEqual(carried(row));
  }
};

describe("the answer of the backend, read back", () => {
  it.each(Object.keys(CASES.cases).sort())("case %s", (key) => {
    const { answer, scope, ...recorded } = CASES.cases[key]!;
    const overview = CASES.overviews[recorded.overview]!;
    const home = readHome(overview);

    if (answer === null) {
      // Only a floor or room can be gone, never the home.
      expect(scope.kind).not.toBe("home");
      return;
    }

    const here = answer.devices
      .filter((device) => device.here)
      .map((device) => device.id)
      .sort();
    if (scope.kind === "home") {
      const drawn = connectionsFromAnswer(answer, home, overview);
      // Every device the backend says is here is one the lens draws.
      expect([...drawn.devices.keys()].sort()).toEqual(here);
      expectCarried(answer, drawn.devices);
      return;
    }

    const scoped =
      scope.kind === "floor"
        ? floorFromAnswer(answer, home, overview, scope.id!)
        : roomFromAnswer(answer, home, overview, scope.id!, "No room yet");
    expect(scoped).toBeDefined();
    // Every line the answer has, lines to a hub too: none is left out.
    expect(scoped!.lines.map((line) => line.key)).toEqual(
      answer.lines.map((line) => line.key),
    );
    expect([...scoped!.connections.devices.keys()].sort()).toEqual(here);
    expectCarried(answer, scoped!.connections.devices);
    // And on the cards: a floor's rooms, or the room itself, never the far
    // ends a room page draws beside it.
    const own =
      scope.kind === "floor" ? scoped!.rooms : scoped!.rooms.slice(0, 1);
    // As a set: one test home has a device twice in a room.
    const onCards = new Set(
      own.flatMap((card) => card.devices.map((device) => device.id)),
    );
    expect([...onCards].sort()).toEqual(here);
  });
});

describe("where a floor's lines leave to", () => {
  // Floors and areas are two registries: a floor and an area on no floor
  // can have the same ID, and each keeps its own name.
  it("names a loose area as an area, also when a floor has its ID", () => {
    const overview = xrayOverview({
      floors: [
        {
          id: "up",
          name: "First floor",
          level: 1,
          icon: null,
          outside: false,
          position: 0,
          areas: ["bedroom"],
        },
        {
          id: "garden",
          name: "Outside",
          level: 0,
          icon: null,
          outside: false,
          position: 1,
          areas: ["patio"],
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
          devices: [],
        },
        {
          id: "patio",
          name: "Patio",
          floor: "garden",
          icon: null,
          outside: false,
          outside_from: null,
          devices: [],
        },
        {
          id: "garden",
          name: "Garden",
          floor: null,
          icon: null,
          outside: false,
          outside_from: null,
          devices: [],
        },
      ],
    });
    const crossing = {
      places: ["garden"],
      no_room: false,
      devices: 0,
      through: [],
    };
    const answer: XrayConnections = {
      devices: [],
      networks: [],
      lines: [],
      nodes: [],
      home_ends: [],
      busiest: null,
      weak: [],
      reach_only: [],
      listen_only: [],
      hidden: [],
      oldest: null,
      nothing: true,
      above: null,
      below: crossing,
      loose: crossing,
    };

    const floor = floorFromAnswer(answer, readHome(overview), overview, "up")!;

    expect(floor.below!.names).toEqual(["Outside"]);
    expect(floor.loose!.names).toEqual(["Garden"]);
  });
});

describe("how many are on a device or behind it, as its network says", () => {
  const line = (from: string, behind: string[]) => ({
    key: `wired:${from}`,
    protocol: "wired",
    from: { kind: "device" as const, id: from },
    to: { kind: "device" as const, id: "switch" },
    strength: null,
    measured: { at: null, exact: false },
    probably: false,
    behind,
    known_from: "client_table",
    status: null,
    backbone: true,
  });
  const answer = (
    lines: ReturnType<typeof line>[],
    clients: Record<string, number> = {},
  ) =>
    ({
      lines,
      devices: Object.entries(clients).map(([id, count]) => ({
        id,
        clients_without_device: count,
      })),
    }) as unknown as XrayConnections;

  it("counts the devices whose way goes over its way in, not itself", () => {
    // An access point with a laptop and a phone on it.
    const found = answer([line("ap", ["ap", "laptop", "phone"])]);

    expect(onOrBehind(found, new Set(["ap"]))).toBe(2);
  });

  it("counts a device once over every line it starts, and its twins'", () => {
    const found = answer([
      line("ap", ["ap", "laptop"]),
      line("ap-twin", ["ap-twin", "laptop", "phone"]),
      line("plug", ["plug", "lamp"]),
    ]);

    expect(onOrBehind(found, new Set(["ap", "ap-twin"]))).toBe(2);
  });

  it("counts the clients with no device, on it and behind it", () => {
    // A switch with one such client, an access point behind it with three,
    // and a laptop on that access point: six in all.
    const found = answer(
      [
        line("switch", ["switch", "ap", "laptop"]),
        line("ap", ["ap", "laptop"]),
      ],
      { switch: 1, ap: 3, laptop: 0 },
    );

    expect(onOrBehind(found, new Set(["switch"]))).toBe(6);
  });

  it("does not count from a line that only ends at it, like a gateway's", () => {
    // The end of the cable: only who passes others on comes in by a line,
    // not a tablet on its Wi-Fi. Counting those would say too few.
    const toGateway = {
      ...line("switch", ["switch", "ap", "laptop"]),
      to: { kind: "device" as const, id: "gateway" },
    };

    expect(
      onOrBehind(answer([toGateway], { gateway: 2 }), new Set(["gateway"])),
    ).toBeUndefined();
  });

  it("counts nothing for a device no line starts at", () => {
    expect(
      onOrBehind(answer([line("plug", ["plug", "lamp"])]), new Set(["ap"])),
    ).toBeUndefined();
  });
});

describe("who passes others on over Wi-Fi or a cable", () => {
  const over = (...networks: string[]) => ({ passes_on_over: networks });

  it("has an access point and a switch, as their network says", () => {
    expect(passesOnRouter(over("wifi"))).toBe(true);
    expect(passesOnRouter(over("wired"))).toBe(true);
    // A FRITZ! with a client on its Wi-Fi and one on its cable.
    expect(passesOnRouter(over("wifi", "wired"))).toBe(true);
  });

  it("leaves out a Bluetooth proxy, and what passes nothing on", () => {
    // On the Wi-Fi itself, passing on Bluetooth only.
    expect(passesOnRouter(over("bluetooth"))).toBe(false);
    expect(passesOnRouter(over())).toBe(false);
  });
});

describe("the lines the picture draws", () => {
  // The backend says every line it knows of: a device's own hop, and one to
  // its hub. The picture draws them all.
  const readBack = (key: string) => {
    const { answer, overview } = CASES.cases[key]!;
    const rows = CASES.overviews[overview]!;
    return { answer: answer!, home: readHome(rows), overview: rows };
  };

  it.each([
    // A Zigbee mesh with its end devices: 27 of the backbone, 58 in all.
    ["3cdfc917ce4f", 27, 58],
    // Thirty Hue bulbs on their bridge: no backbone, thirty lines to a hub.
    ["42169b8f2ace", 0, 30],
    // A coordinator, its plug, and the Hue bulb on its bridge.
    ["29d68b769b4d", 1, 6],
  ])("draws every line of the whole home %s", (key, backbone, every) => {
    const { answer, home, overview } = readBack(key);

    const connections = connectionsFromAnswer(answer, home, overview);

    expect(answer.lines).toHaveLength(every);
    expect(connections.lines).toHaveLength(every);
    expect(connections.lines.filter((line) => line.backbone)).toHaveLength(
      backbone,
    );
    expect(
      connections.lines
        .filter((line) => line.throughHub)
        .map((line) => line.key),
    ).toEqual(
      answer.lines
        .filter((line) => line.known_from === "through_hub")
        .map((line) => line.key),
    );
    // A node is drawn only where a line ends at it.
    for (const node of connections.nodes) {
      expect(connections.lines.some((line) => line.node === node.key)).toBe(
        true,
      );
    }
  });

  it("carries what a network says of a line to its hub", () => {
    const { answer, home, overview } = readBack("42169b8f2ace");

    const connections = connectionsFromAnswer(answer, home, overview);

    expect(connections.lines.map((line) => line.status ?? null)).toEqual(
      answer.lines.map((line) => line.status),
    );
  });

  it("draws a line to a hub on a floor and in a room too", () => {
    const key = Object.keys(CASES.cases)
      .sort()
      .find((each) => {
        const { scope, answer } = CASES.cases[each]!;
        return scope.kind === "floor" && (answer?.lines.length ?? 0) > 0;
      })!;
    const { answer, home, overview } = readBack(key);
    const { scope } = CASES.cases[key]!;
    const [line] = answer.lines;
    const withHub: XrayConnections = {
      ...answer,
      lines: [
        ...answer.lines,
        {
          ...line!,
          key: "hub-line",
          known_from: "through_hub",
          status: "issue",
          backbone: false,
        },
      ],
    };

    const floor = floorFromAnswer(withHub, home, overview, scope.id!);

    const hubLine = floor!.lines.find((each) => each.key === "hub-line")!;
    expect(floor!.lines).toHaveLength(answer.lines.length + 1);
    expect(hubLine.throughHub).toBe(true);
    expect(hubLine.status).toBe("issue");
  });

  it("says a bridge's last word only where the line says so", () => {
    // The backend says it of the line, folded too: a message that failed
    // on its radio is never the bridge's last word. See `test_reading.py`.
    const { answer, home, overview } = readBack("42169b8f2ace");
    const hubLine = answer.lines.find(
      (line) =>
        line.from.kind === "device" && line.known_from === "through_hub",
    )!;
    const read = (last: boolean) =>
      connectionsFromAnswer(
        {
          ...answer,
          lines: answer.lines.map((line) =>
            line === hubLine
              ? { ...line, status: "unreachable", status_last: last }
              : line,
          ),
        },
        home,
        overview,
      ).lines.find((line) => line.key === hubLine.key)!.statusLast;

    expect(read(true)).toBe(true);
    expect(read(false)).toBe(false);
  });

  it("says who does not reach a device as the line says, not as its bridge last did", () => {
    // A message tried and failed, after its bridge said it does not reach
    // it: the try says so now. Never credited to the bridge.
    const { answer, home, overview } = readBack("42169b8f2ace");
    const hubLine = answer.lines.find(
      (line) =>
        line.from.kind === "device" && line.known_from === "through_hub",
    )!;
    const id = (hubLine.from as { id: string }).id;
    const read = (by: "bridge" | "tried") =>
      connectionsFromAnswer(
        {
          ...answer,
          lines: answer.lines.map((line) =>
            line === hubLine
              ? { ...line, status: "unreachable", unreachable_by: by }
              : line,
          ),
          devices: answer.devices.map((device) =>
            device.id === id
              ? {
                  ...device,
                  says: { status: "unreachable", by: "Hue Bridge", last: true },
                }
              : device,
          ),
        },
        home,
        overview,
      ).lines.find((line) => line.key === hubLine.key)!.unreachableBy;

    expect(read("tried")).toBe("tried");
    expect(read("bridge")).toBe("bridge");
  });

  it("counts what is on a device by the backbone only", () => {
    const { answer } = readBack("3cdfc917ce4f");
    const leaf = answer.lines.find((line) => !line.backbone)!;
    const id = (leaf.from as { id: string }).id;

    // Its own hop starts no line of the backbone: no count, as before.
    expect(onOrBehind(answer, new Set([id]))).toBeUndefined();
  });
});

describe("a twin on Connections", () => {
  it("is drawn as what its twin says it is, under its own name", () => {
    // The plug of this home says nothing of what it is; a twin from
    // another integration is a power sensor. Its kind stays its own.
    const { answer, overview: key } = CASES.cases["29d68b769b4d"]!;
    const plain = CASES.overviews[key]!;
    const plug = answer!.devices.find(
      (device) => device.here && device.way !== "hub",
    )!;
    const own = plain.devices.find((device) => device.id === plug.id)!;
    const overview = xrayOverview({
      ...plain,
      devices: [
        ...plain.devices.map((device) =>
          device.id === plug.id
            ? { ...device, domain: null, device_class: null, icon: null }
            : device,
        ),
        {
          ...own,
          id: "meter",
          name: "Meter",
          kind: "device",
          twin_of: plug.id,
          domain: "sensor",
          device_class: "power",
          icon: null,
        },
      ],
    });

    const drawn = connectionsFromAnswer(
      answer!,
      readHome(overview),
      overview,
    ).devices.get(plug.id)!;

    expect(drawn).toMatchObject({
      name: own.name,
      kind: own.kind,
      domain: "sensor",
      device_class: "power",
    });
  });
});
