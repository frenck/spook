/**
 * Rooms and Problems count the same home the same: the panel's half.
 *
 * `tests/xray/xray_problems_cases.json` is the overview of the home in
 * `tests/xray/xray_problems_house.py`, the way the backend gives it. The
 * backend's Problems counts it in `tests/xray/test_problems.py`; here the
 * whole home (`readHome`) and each room (`readRoom`) count it. Both halves
 * hold the same expected counts, so neither can drift alone.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { XrayArea } from "@spook/shared/websocket/xray-area";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import { readHome, type DrawnDevice } from "../src/xray";
import { readRoom } from "../src/xray-area";
import { areaDevice } from "./xray-area-fixtures";

interface Counts {
  total: number;
  unreachable: number;
  low: number;
}

interface Cases {
  overview: XrayOverview;
  expected: Record<string, Counts>;
}

const CASES = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "../../../tests/xray/xray_problems_cases.json"),
    "utf8",
  ),
) as Cases;

const counted = (marks: readonly { mark: string }[]): Counts => ({
  total: marks.length,
  unreachable: marks.filter((each) => each.mark === "unreachable").length,
  low: marks.filter((each) => each.mark === "low").length,
});

/** What `spook/xray/area` answers for a room of the overview, links aside. */
const roomAnswer = (
  overview: XrayOverview,
  areaId: string | null,
): XrayArea => {
  const ids =
    areaId === null
      ? overview.no_room
      : overview.areas.find((area) => area.id === areaId)!.devices;
  const area = overview.areas.find((each) => each.id === areaId);
  return {
    area: area
      ? { id: area.id, name: area.name, floor: area.floor, icon: area.icon }
      : null,
    devices: ids.map((id) =>
      areaDevice(
        id,
        overview.devices.find((device) => device.id === id),
      ),
    ),
    entities: [],
    links: [],
    others: {},
  };
};

describe("Rooms and Problems count the same", () => {
  const home = readHome(CASES.overview);
  const homeAreas = new Map<string, DrawnDevice[]>([
    ...home.floors.flatMap((floor) =>
      floor.areas.map((area): [string, DrawnDevice[]] => [
        area.id,
        area.devices,
      ]),
    ),
    ["null", home.noRoom],
  ]);

  it.each(Object.entries(CASES.expected))(
    "counts %s the same on the whole home",
    (area, expected) => {
      expect(counted(homeAreas.get(area)!)).toEqual(expected);
    },
  );

  it.each(Object.entries(CASES.expected))(
    "counts %s the same in the room",
    (area, expected) => {
      const room = readRoom(
        roomAnswer(CASES.overview, area === "null" ? null : area),
        CASES.overview,
      );
      expect(counted(room.groups.flatMap((group) => group.devices))).toEqual(
        expected,
      );
    },
  );
});
