/**
 * The room and floor pages of What uses it and the AI agents' tool say the
 * same numbers: the panel's half.
 *
 * `tests/xray/xray_usage_cases.json` is the overview and the counts of the
 * home in `tests/xray/xray_usage_home.py`, the way the backend gives them,
 * and what `spook__xray_uses` says for each room and each floor. The
 * tool's half is in `tests/ectoplasms/homeassistant/tools/test_xray_uses.py`;
 * here the pages say them. Both hold the same file, so neither can drift
 * alone.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { XrayArea } from "@spook/shared/websocket/xray-area";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type { XrayUsageCounts } from "@spook/shared/websocket/xray-usage-counts";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { homeAssistant, mountPanel } from "./home-assistant";
import { areaDevice } from "./xray-area-fixtures";

afterEach(() => {
  document.body.innerHTML = "";
});
enableAutoUnmount(afterEach);

interface Said {
  used: number;
  total: number;
  nowhere: number;
  places: number;
  /** Of those found nowhere, the hubs found through what is behind them. */
  behind: number;
}

interface Cases {
  overview: XrayOverview;
  counts: XrayUsageCounts;
  /** What the tool says for each room and each floor. */
  expected: { rooms: Record<string, Said>; floors: Record<string, Said> };
}

const CASES = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "../../../tests/xray/xray_usage_cases.json"),
    "utf8",
  ),
) as Cases;

/** What `spook/xray/area` answers for a room of the overview, links aside. */
const roomAnswer = (overview: XrayOverview, areaId: string): XrayArea => {
  const area = overview.areas.find((each) => each.id === areaId)!;
  return {
    area: { id: area.id, name: area.name, floor: area.floor, icon: area.icon },
    devices: area.devices.map((id) =>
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

/** The values a line of the side says, read from its test translation. */
const valuesOf = (text: string): Record<string, number> =>
  JSON.parse(
    text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1),
  ) as Record<string, number>;

/** The five numbers a side says, read from its lines; no line is 0. */
const saidBy = (
  side: ReturnType<Awaited<ReturnType<typeof mountPanel>>["wrapper"]["find"]>,
  scope: "room" | "floor",
): Said => {
  const used = valuesOf(side.find(`[data-xray-uses-${scope}-used]`).text());
  return {
    used: used.used!,
    total: used.total!,
    nowhere: valuesOf(side.find(`[data-xray-uses-${scope}-nowhere]`).text())
      .count!,
    places: valuesOf(side.find(`[data-xray-uses-${scope}-places]`).text())
      .count!,
    behind: side.find(`[data-xray-uses-${scope}-behind]`).exists()
      ? valuesOf(side.find(`[data-xray-uses-${scope}-behind]`).text()).count!
      : 0,
  };
};

describe("the floor page says what the tool says", () => {
  it.each(Object.entries(CASES.expected.floors))(
    "says the numbers of %s",
    async (floorId, expected) => {
      const fake = homeAssistant();
      fake.state.xray = structuredClone(CASES.overview);
      fake.state.xrayUsageCounts = structuredClone(CASES.counts);

      const { wrapper } = await mountPanel(
        fake.hass,
        `/xray/floor/${floorId}?view=picture&lens=who_uses`,
      );
      await flushPromises();

      expect(
        saidBy(wrapper.find("aside[data-xray-uses-side]"), "floor"),
      ).toEqual(expected);
    },
  );
});

describe("the room page says what the tool says", () => {
  it.each(Object.entries(CASES.expected.rooms))(
    "says the numbers of %s",
    async (areaId, expected) => {
      const fake = homeAssistant();
      fake.state.xray = structuredClone(CASES.overview);
      fake.state.xrayUsageCounts = structuredClone(CASES.counts);
      const faked = fake.callWS.getMockImplementation()!;
      fake.callWS.mockImplementation((async (
        message: Record<string, unknown>,
      ) =>
        message.type === "spook/xray/area"
          ? structuredClone(roomAnswer(CASES.overview, areaId))
          : faked(message)) as typeof faked);

      const { wrapper } = await mountPanel(
        fake.hass,
        `/xray/area/${areaId}?view=picture&lens=who_uses`,
      );
      await flushPromises();

      expect(
        saidBy(wrapper.find("aside[data-xray-uses-side]"), "room"),
      ).toEqual(expected);
      // A tile for every thing counted, and a mark on each.
      expect(
        wrapper
          .findAll("[data-xray-device]")
          .filter((tile) => tile.attributes("data-use")),
      ).toHaveLength(expected.total);
    },
  );
});
