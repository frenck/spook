import { icons } from "@iconify-json/mdi";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  homeAssistant,
  homeAssistantIcons,
  mountPanel,
  xrayOverview,
} from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  delete (window as { customIcons?: unknown }).customIcons;
  delete (window as { customIconsets?: unknown }).customIconsets;
});
enableAutoUnmount(afterEach);

const area = (id: string, icon: string | null) => ({
  id,
  name: id,
  floor: "ground",
  icon,
  outside: false,
  outside_from: null,
  devices: [`${id}-lamp`],
});

const lamp = (id: string): XrayDevice => ({
  id: `${id}-lamp`,
  name: "Lamp",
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
});

const AREAS = ["rocket", "ghost", "unknown", "none"];

describe("the icon of an area in X-ray", () => {
  it("is the one it has in Home Assistant, from any set Home Assistant draws", async () => {
    const fake = homeAssistant();
    homeAssistantIcons();
    fake.state.xray = xrayOverview({
      floors: [
        {
          id: "ground",
          name: "Ground floor",
          level: 0,
          icon: null,
          outside: false,
          position: 0,
          areas: AREAS,
        },
      ],
      areas: [
        area("rocket", "mdi:rocket-launch"),
        area("ghost", "spook:ghost"),
        area("unknown", "nope:sofa"),
        area("none", null),
      ],
      devices: AREAS.map(lamp),
      counts: {
        floors: 1,
        areas: AREAS.length,
        devices: AREAS.length,
        things: AREAS.length,
        entities: 0,
        hubs: 0,
        no_room: 0,
        services: 0,
        unavailable: 0,
        disabled: 0,
      },
    });

    const { wrapper } = await mountPanel(fake.hass, "/xray");
    await vi.dynamicImportSettled();
    await flushPromises();

    // The first drawing of the tile of this room: its icon, before its name.
    const iconOf = (id: string) =>
      wrapper
        .findAll("[data-xray-area]")
        .find((tile) => tile.text().includes(id))!
        .find("svg path")
        .attributes("d");
    const fallback = /d="([^"]+)"/.exec(icons.icons["texture-box"]!.body)![1];

    expect(iconOf("rocket")).toBe("M6");
    expect(iconOf("ghost")).toBe("S-ghost");
    expect(iconOf("unknown")).toBe(fallback);
    expect(iconOf("none")).toBe(fallback);
  });
});
