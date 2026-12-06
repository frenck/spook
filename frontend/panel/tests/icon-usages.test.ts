import type { IconUsages } from "@spook/shared/websocket/icons-usages";
import { flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  iconsInUse,
  oldNamesUsed,
  usagesOf,
  wayToUsage,
} from "../src/icon-usages";
import {
  homeAssistant,
  homeAssistantIcons,
  mountPanel,
} from "./home-assistant";

const BOAT = { name: "boat", path: "M2 20h20z", viewBox: "0 0 24 24" };

/** Where the icons of a small home are used. */
const USAGES: IconUsages = {
  icons: {
    "my:boat": [
      {
        kind: "entity",
        id: "light.ceiling",
        name: "Ceiling",
        edit_url:
          "/config/entities?more-info-entity-id=light.ceiling&more-info-view=settings",
      },
      {
        kind: "dashboard",
        id: "lovelace",
        name: "Home",
        edit_url: "/lovelace/garden?edit=1",
        where: "Garden",
        as: "my:ship",
      },
      {
        kind: "automation",
        id: "automation.sail",
        name: "Sail away",
        edit_url: "/config/automation/edit/sail",
      },
    ],
    "mdi:ghost": [
      {
        kind: "sidebar",
        id: "spook",
        name: "Spook",
        edit_url: "/spook/settings?section=sidebar",
      },
    ],
  },
  not_read: [],
};

/** A Home Assistant with a boat of your own, used in a few places. */
const withUsedBoat = () => {
  const home = homeAssistant();
  home.state.localIcons = {
    folder: "spook/icons",
    folder_exists: true,
    icons: structuredClone([BOAT]),
    unusable: [],
  };
  home.state.iconUsages = structuredClone(USAGES);
  return home;
};

beforeEach(() => {
  homeAssistantIcons();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { customIcons?: unknown }).customIcons;
  delete (window as { customIconsets?: unknown }).customIconsets;
  document.body.innerHTML = "";
});

describe("where an icon is used", () => {
  it("lists the places by kind: dashboards first, then by name", () => {
    expect(usagesOf(USAGES, "my:boat").map((usage) => usage.kind)).toEqual([
      "dashboard",
      "automation",
      "entity",
    ]);
    expect(usagesOf(USAGES, "mdi:lamp")).toEqual([]);
    expect(usagesOf(undefined, "my:boat")).toEqual([]);
  });

  it("knows the icons in use, and the old names they are used by", () => {
    expect([...iconsInUse(USAGES)].sort()).toEqual(["mdi:ghost", "my:boat"]);
    expect(oldNamesUsed(USAGES.icons["my:boat"]!)).toEqual(["my:ship"]);
  });

  it("goes to the sidebar in the panel, an entity by its ID, the rest by path", () => {
    const [entity, dashboard] = USAGES.icons["my:boat"]!;
    expect(wayToUsage(USAGES.icons["mdi:ghost"]![0]!)).toEqual({
      panel: "/settings?section=sidebar",
    });
    expect(wayToUsage(entity!)).toMatchObject({ entity: "light.ceiling" });
    expect(wayToUsage(dashboard!)).toEqual({ path: "/lovelace/garden?edit=1" });
    expect(
      wayToUsage({ kind: "customize", id: "light.x", name: "light.x" }),
    ).toBeUndefined();
  });
});

describe("the Icons tab, on where icons are used", () => {
  it("shows the places on the detail, with the old name a place uses", async () => {
    const home = withUsedBoat();
    const { wrapper } = await mountPanel(home.hass, "/icons?icon=my:boat");
    await flushPromises();

    expect(home.hass.callWS).toHaveBeenCalledWith({
      type: "spook/icons/usages",
    });
    const places = document.body.querySelectorAll("[data-usages] [data-usage]");
    expect(
      [...places].map((place) => place.getAttribute("data-usage")),
    ).toEqual(["dashboard", "automation", "entity"]);
    expect(
      document.body.querySelector("[data-usages] [data-as]")?.textContent,
    ).toContain("my:ship");
    wrapper.unmount();
  });

  it("says when nothing uses an icon", async () => {
    const home = withUsedBoat();
    const { wrapper } = await mountPanel(home.hass, "/icons?icon=mdi:hammer");
    await flushPromises();

    expect(document.body.querySelector("[data-not-used]")).not.toBeNull();
    wrapper.unmount();
  });

  it("filters the grid to the icons used in your home", async () => {
    const home = withUsedBoat();
    const { wrapper, router } = await mountPanel(home.hass, "/icons");
    await flushPromises();

    document.body.querySelector<HTMLButtonElement>("[data-used]")!.click();
    await flushPromises();

    expect(router.currentRoute.value.query.used).toBe("1");
    expect(document.body.querySelector("[data-used]")?.textContent).toContain(
      "2",
    );
    wrapper.unmount();
  });

  it("shows where it is used before a rename and a delete, and changes none of it", async () => {
    const home = withUsedBoat();
    const { wrapper } = await mountPanel(home.hass, "/icons?icon=my:boat");
    await flushPromises();

    document.body
      .querySelector<HTMLButtonElement>("[data-rename-start]")!
      .click();
    await flushPromises();
    expect(
      document.body.querySelector("[data-rename-usages]")?.textContent,
    ).toContain('"count":3');

    document.body
      .querySelector<HTMLButtonElement>("[data-rename] button[type=button]")
      ?.click();
    await flushPromises();
    document.body.querySelector<HTMLButtonElement>("[data-delete]")!.click();
    await flushPromises();
    expect(
      document.body.querySelector("[data-delete-usages]")?.textContent,
    ).toContain('"count":3');

    // Only shown: nothing was renamed or deleted, nothing else written.
    for (const type of ["update", "delete"]) {
      expect(home.hass.callWS).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: `spook/local_icons/${type}` }),
      );
    }
    wrapper.unmount();
  });
});
