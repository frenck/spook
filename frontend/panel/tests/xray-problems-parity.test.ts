/**
 * Rooms and Problems count the same home the same: the panel's half.
 *
 * `tests/xray/xray_problems_cases.json` is the overview of the home in
 * `tests/xray/xray_problems_house.py`, the way the backend gives it, and
 * what the backend's Problems answers for it. The backend's Problems counts
 * it in `tests/xray/test_problems.py`; here the whole home (`readHome`) and
 * each room (`readRoom`) count it. Both halves hold the same expected
 * counts, so neither can drift alone. On the page, the count of Rooms leads
 * to the very same number in Problems. The same for each floor
 * (`homeOfFloor`), against what the backend's Problems answers for it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { XrayArea } from "@spook/shared/websocket/xray-area";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type { XrayProblems } from "@spook/shared/websocket/xray-problems";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { VIEW_KEY } from "../src/composables/xray-view";
import { homeOfFloor, readHome, type DrawnDevice } from "../src/xray";
import { readRoom } from "../src/xray-area";
import { homeAssistant, mountPanel } from "./home-assistant";
import { areaDevice } from "./xray-area-fixtures";

afterEach(() => {
  document.body.innerHTML = "";
  window.localStorage.clear();
});
enableAutoUnmount(afterEach);

interface Counts {
  total: number;
  unreachable: number;
  low: number;
}

interface Cases {
  overview: XrayOverview;
  /** What the backend's Problems answers for this home. */
  problems: XrayProblems;
  expected: Record<string, Counts>;
  /** What the backend's Problems answers for each floor. */
  problems_floors: Record<string, XrayProblems>;
  expected_floors: Record<string, Counts>;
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

describe("the count of Rooms leads to the same number in Problems", () => {
  it("counts twins once and a service that is down never", async () => {
    // A twin pair whose leader is switched off and whose twin is down, and
    // a weather service that is down too: one thing not reachable, not
    // two, and a service is never one. The doorbell on the porch, marked
    // outside, counts like any other.
    const devices = CASES.overview.devices;
    expect(devices.find((each) => each.id === "Plug router")!.twin_of).toBe(
      "Plug",
    );
    expect(devices.find((each) => each.id === "Weather")).toMatchObject({
      kind: "service",
      state: "unavailable",
    });
    const unreachable = readHome(CASES.overview).unreachable.length;
    expect(unreachable).toBe(5);

    const { hass, state } = homeAssistant();
    state.xray = structuredClone(CASES.overview);
    state.xrayProblems = structuredClone(CASES.problems);
    // Problems opens in the remembered view: the list names every device.
    window.localStorage.setItem(VIEW_KEY, "list");
    const { wrapper, router } = await mountPanel(hass, "/xray?view=picture");

    const row = wrapper.find('[data-xray-look="unreachable"]');
    expect(row.text()).toContain(
      `xray.side.unreachable {"count":${unreachable}}`,
    );
    const link = row.find("a");
    expect(link.attributes("href")).toBe(
      "/xray?lens=problems&filter=unreachable",
    );

    await link.trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({
      lens: "problems",
      filter: "unreachable",
    });

    const chip = wrapper.find('[data-xray-look-filter-chip="unreachable"]');
    expect(chip.attributes("aria-pressed")).toBe("true");
    expect(chip.text()).toContain(`{"count":${unreachable}}`);
    expect(
      wrapper.findAll(
        '[data-xray-look-list] .xray-look-row-icon[data-kind="unreachable"]',
      ),
    ).toHaveLength(unreachable);
  });
});

describe("Rooms and Problems count a floor the same", () => {
  const home = readHome(CASES.overview);

  it.each(Object.entries(CASES.expected_floors))(
    "counts %s the same on its own page",
    (floorId, expected) => {
      const floor = homeOfFloor(home, floorId)!;
      expect({
        total: floor.counts.devices,
        unreachable: floor.unreachable.length,
        low: floor.low.length,
      }).toEqual(expected);
      // What the backend's Problems answers for the same floor.
      const problems = CASES.problems_floors[floorId]!;
      expect(problems.counts.unreachable).toBe(expected.unreachable);
      expect(problems.counts.low).toBe(expected.low);
    },
  );

  it.each(Object.keys(CASES.expected_floors))(
    "leads from the count of Rooms on %s to the same number in Problems on it",
    async (floorId) => {
      const expected = CASES.expected_floors[floorId]!;
      const { hass, state } = homeAssistant();
      state.xray = structuredClone(CASES.overview);
      state.xrayProblems = structuredClone(CASES.problems_floors[floorId]!);
      window.localStorage.setItem(VIEW_KEY, "list");
      const { wrapper, router } = await mountPanel(
        hass,
        `/xray/floor/${floorId}?view=picture`,
      );
      await flushPromises();

      for (const kind of ["unreachable", "low"] as const) {
        const row = wrapper.find(`[data-xray-look="${kind}"]`);
        if (expected[kind] === 0) {
          expect(row.exists()).toBe(false);
          continue;
        }

        expect(row.text()).toContain(
          `xray.side.${kind} {"count":${expected[kind]}}`,
        );
        await row.find("a").trigger("click");
        await flushPromises();
        expect(router.currentRoute.value.path).toBe(`/xray/floor/${floorId}`);

        const chip = wrapper.find(`[data-xray-look-filter-chip="${kind}"]`);
        expect(chip.attributes("aria-pressed")).toBe("true");
        expect(chip.text()).toContain(`{"count":${expected[kind]}}`);
        expect(
          wrapper.findAll(
            `[data-xray-look-list] .xray-look-row-icon[data-kind="${kind}"]`,
          ),
        ).toHaveLength(expected[kind]);

        await router.push(`/xray/floor/${floorId}?view=picture`);
        await flushPromises();
      }
    },
  );
});
