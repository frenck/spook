/**
 * What `spook/xray/connections` answers, read back into what the lens
 * draws: the same as the panel's own readers make of the same home, on
 * every case of `tests/xray_connections_cases.json`, the backend's cases.
 *
 * Not compared, as the backend no longer says them: a network's ages per
 * device (the backend cuts the home itself), a source's fields the lens
 * never shows, the whole home's backbone a floor or room carried along
 * without drawing it, and a room's line keys (the backend keys a device
 * elsewhere by its ID alone), and whether a device's last message did not
 * get there or was heard, which only fed the panel's own cuts. Null and
 * left out are the same.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { XrayConnections } from "@spook/shared/websocket/xray-connections";
import type { XrayLinks } from "@spook/shared/websocket/xray-links";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import { readHome } from "../src/xray";
import { xrayOverview } from "./home-assistant";
import { readConnections } from "../src/xray-connections";
import {
  connectionsFromAnswer,
  floorFromAnswer,
  roomFromAnswer,
} from "../src/xray-connections-answer";
import { readFloor } from "../src/xray-connections-floor";
import { readRoom } from "../src/xray-connections-room";

interface Cases {
  overviews: Record<string, XrayOverview>;
  links: Record<string, XrayLinks>;
  cases: Record<
    string,
    {
      overview: string;
      links: string;
      scope: { kind: "home" | "floor" | "area"; id: string | null };
      answer: XrayConnections | null;
    }
  >;
}

const CASES: Cases = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "../../../tests/xray_connections_cases.json"),
    "utf8",
  ),
);

const NO_ROOM_NAME = "No room yet";

/** Leave out what the backend no longer says, and keys only it gives. */
const comparable = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value, function (this: object, key, inner) {
      if (key === "ages" || (key !== "" && inner === null)) {
        return undefined;
      }
      // Of a device, only the panel's own reader says these, for its cuts.
      if ((key === "tried" || key === "heard") && "way" in this) {
        return undefined;
      }
      if (inner instanceof Map) {
        return Object.fromEntries(inner);
      }
      if (inner instanceof Set) {
        return [...inner];
      }
      if (key === "problems" && Array.isArray(inner)) {
        return inner.map(({ entry_id, title, problem }) => ({
          entry_id,
          title,
          problem,
        }));
      }
      return inner;
    }),
  );

/** A floor or room without the whole home's backbone it carried along. */
const cut = <Scope extends { connections: object }>(
  scope: Scope | null | undefined,
) =>
  scope && {
    ...scope,
    connections: { ...scope.connections, backbones: [], nodes: [] },
  };

/** A room's lines without their keys, which the backend gives its own. */
const keyless = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value, (key, inner) => (key === "key" ? undefined : inner)),
  );

describe("the answer of the backend, read back", () => {
  it.each(Object.keys(CASES.cases).sort())("case %s", (key) => {
    const recorded = CASES.cases[key]!;
    const overview = CASES.overviews[recorded.overview]!;
    const links = CASES.links[recorded.links]!;
    const home = readHome(overview);
    const connections = readConnections(home, overview, links);
    const { answer, scope } = recorded;

    if (scope.kind === "home") {
      expect(
        comparable(connectionsFromAnswer(answer!, home, overview)),
      ).toEqual(comparable(connections));
      return;
    }

    if (scope.kind === "floor") {
      const floor = readFloor(home, overview, links, connections, scope.id!);
      expect(
        comparable(
          answer && floorFromAnswer(answer, home, overview, scope.id!),
        ),
      ).toEqual(comparable(cut(floor) ?? null));
      return;
    }

    const room = readRoom(
      home,
      overview,
      links,
      connections,
      scope.id!,
      NO_ROOM_NAME,
    );
    expect(
      keyless(
        comparable(
          answer &&
            roomFromAnswer(answer, home, overview, scope.id!, NO_ROOM_NAME),
        ),
      ),
    ).toEqual(keyless(comparable(cut(room) ?? null)));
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
          areas: ["bedroom"],
        },
        {
          id: "garden",
          name: "Outside",
          level: 0,
          icon: null,
          areas: ["patio"],
        },
      ],
      areas: [
        {
          id: "bedroom",
          name: "Bedroom",
          floor: "up",
          icon: null,
          devices: [],
        },
        {
          id: "patio",
          name: "Patio",
          floor: "garden",
          icon: null,
          devices: [],
        },
        { id: "garden", name: "Garden", floor: null, icon: null, devices: [] },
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
