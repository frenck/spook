/**
 * The icon somebody gave a device or an entity in Home Assistant, the way
 * X-ray draws it: over its own pick, and back to that pick for one it
 * cannot draw, without asking the internet.
 */
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import type { XrayUsageCounts } from "@spook/shared/websocket/xray-usage-counts";
import ui from "@nuxt/ui/vue-plugin";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Icon } from "../src/spook-icons";
import { readHome } from "../src/xray";
import {
  deviceIcon,
  deviceIconOf,
  entityIcon,
  entityIconOf,
} from "../src/xray-area-icons";
import { readUses } from "../src/xray-uses";
import { homeAssistantIcons, xrayOverview } from "./home-assistant";
import XrayIconProbe from "./XrayIconProbe.vue";

let fetchMdi: ReturnType<typeof homeAssistantIcons>["fetchMdi"];

beforeEach(() => {
  ({ fetchMdi } = homeAssistantIcons());
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { customIcons?: unknown }).customIcons;
  delete (window as { customIconsets?: unknown }).customIconsets;
});

/** Every address asked while drawing. */
const asked = () => fetchMdi.mock.calls.map(([url]) => String(url));

/** Draw an icon the way X-ray's pages do. */
const draw = async (icon: Icon) => {
  const wrapper = mount(XrayIconProbe, {
    props: { icon },
    global: { plugins: [ui] },
  });
  await flushPromises();
  return wrapper;
};

const lamp = (icon: string | null) => ({
  kind: "device",
  domain: "light",
  icon,
});

describe("the icon of a device", () => {
  it.each([[null], [""], ["lamp"], ["mdi:"], ["mdi lamp"]])(
    "is what it is for %j, which is no icon",
    (icon) => {
      expect(deviceIconOf(lamp(icon))).toBe(deviceIcon(lamp(icon)));
    },
  );

  it("is the one somebody gave it, the same one every time", () => {
    const given = deviceIconOf(lamp("mdi:ghost"));

    expect(typeof given).toBe("object");
    expect(deviceIconOf(lamp("mdi:ghost"))).toBe(given);
    expect(deviceIconOf(lamp("mdi:hammer"))).not.toBe(given);
  });

  it("stays a hub for a hub, whatever icon it has", () => {
    const hub = { kind: "hub", domain: null, icon: "mdi:ghost" };

    expect(deviceIconOf(hub)).toBe(deviceIcon(hub));
  });
});

describe("the icon of an entity", () => {
  it("is its domain's without one", () => {
    expect(entityIconOf({ domain: "light", icon: null })).toBe(
      entityIcon("light"),
    );
  });

  it("is the one somebody gave it", () => {
    expect(typeof entityIconOf({ domain: "light", icon: "mdi:ghost" })).toBe(
      "object",
    );
  });
});

describe("drawing the icon somebody gave", () => {
  it("draws one of Material Design Icons from Home Assistant, in its size", async () => {
    const wrapper = await draw(deviceIconOf(lamp("mdi:ghost")));

    const svg = wrapper.find("svg[data-icon-drawing]");
    expect(svg.find("path").attributes("d")).toBe("M2");
    expect(svg.classes()).toContain("size-4");
    expect(asked().every((url) => url.includes("/static/mdi/"))).toBe(true);
  });

  it("draws one of an icon set Home Assistant has, like Spook's", async () => {
    const wrapper = await draw(deviceIconOf(lamp("spook:ghost")));

    expect(wrapper.find("svg[data-icon-drawing] path").attributes("d")).toBe(
      "S-ghost",
    );
  });

  it("draws its own pick for a set that is not loaded, and asks nobody", async () => {
    // A valve's own pick is one of Spook's own icons, so what is drawn says
    // which one it is.
    const valve = { kind: "device", domain: "valve", icon: "nope:sofa" };

    const wrapper = await draw(deviceIconOf(valve));

    expect(wrapper.find("svg[data-icon-drawing]").exists()).toBe(false);
    expect(wrapper.find('[data-spook-icon="motorized-valve"]').exists()).toBe(
      true,
    );
    expect(wrapper.text()).toBe("");
    expect(fetchMdi).not.toHaveBeenCalled();
  });

  it("draws its own pick for a name the set does not know", async () => {
    const valve = { kind: "device", domain: "valve", icon: "mdi:not-there" };

    const wrapper = await draw(deviceIconOf(valve));

    expect(wrapper.find('[data-spook-icon="motorized-valve"]').exists()).toBe(
      true,
    );
    expect(asked().every((url) => url.includes("/static/mdi/"))).toBe(true);
  });
});

const device = (
  id: string,
  overrides: Partial<XrayDevice> = {},
): XrayDevice => ({
  id,
  name: id,
  kind: "device",
  integration: "test",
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

const NO_COUNTS: XrayUsageCounts = {
  things: {},
  areas: {},
  floors: {},
  behind: {},
  places: 0,
  kinds: {},
  not_read: {
    dashboards_not_loaded: [],
    dashboards_drawn_by_home_assistant: [],
    disabled: { automation: 0, script: 0 },
    unsure: [],
    devices_read_in: ["automation", "script"],
    yaml_template_entities_read_for: ["area", "floor", "label"],
  },
};

describe("a row of a list", () => {
  const usesOf = (devices: XrayDevice[]) => {
    const overview = xrayOverview({
      areas: [
        {
          id: "hall",
          name: "Hall",
          floor: null,
          icon: null,
          outside: false,
          outside_from: null,
          devices: devices.map((each) => each.id),
        },
      ],
      devices,
    });
    return readUses(readHome(overview), overview, NO_COUNTS);
  };

  it("draws its own pick for a set that is not loaded, and asks nobody", async () => {
    const reading = usesOf([
      device("valve", { domain: "valve", icon: "nope:sofa" }),
    ]);

    const wrapper = await draw(reading.things.get("valve")!.icon);

    expect(wrapper.find('[data-spook-icon="motorized-valve"]').exists()).toBe(
      true,
    );
    expect(fetchMdi).not.toHaveBeenCalled();
  });

  it("takes the icon of the twin it takes what it is from", () => {
    const reading = usesOf([
      device("lamp", { domain: "light", icon: "mdi:ghost", same_as: ["cast"] }),
      device("cast", {
        twin_of: "lamp",
        same_as: ["lamp"],
        icon: "mdi:hammer",
      }),
    ]);

    expect(reading.things.get("lamp")!.icon).toBe(
      deviceIconOf(lamp("mdi:ghost")),
    );
  });
});
