import type { HomeAssistant } from "@spook/shared/hass";
import { enableAutoUnmount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Door } from "../src/hass";
import { homeAssistant, mountPanel } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
});

enableAutoUnmount(afterEach);

const BACK = "a[href='/config/integrations/integration/spook']";

const menuButton = (wrapper: VueWrapper) =>
  wrapper.find("button[aria-label$='.open_sidebar>']");

const panelIn = (hass: HomeAssistant, title: string | null) => {
  hass.panels = {
    ...hass.panels,
    spook: {
      component_name: "custom",
      icon: null,
      title,
      url_path: "spook",
      require_admin: true,
      show_in_sidebar: title !== null,
    },
  };
};

const mountDoor = async (
  door: Door,
  changes: Partial<HomeAssistant>,
  narrow = false,
) => {
  const { hass } = homeAssistant();
  panelIn(hass, "Spook");
  Object.assign(hass, changes);

  return mountPanel(hass, door === "xray" ? "/xray" : "/", door, narrow);
};

describe.each<Door>(["spook", "xray"])("the menu button of %s", (door) => {
  // What `ha-menu-button` does on Home Assistant's own pages.
  it.each([
    { dockedSidebar: "docked", narrow: false, shown: false },
    { dockedSidebar: "auto", narrow: false, shown: false },
    { dockedSidebar: "always_hidden", narrow: false, shown: true },
    { dockedSidebar: "docked", narrow: true, shown: true },
    { dockedSidebar: "auto", narrow: true, shown: true },
    { dockedSidebar: "always_hidden", narrow: true, shown: true },
  ] as const)(
    "shown: $shown, with the sidebar $dockedSidebar and narrow: $narrow",
    async ({ dockedSidebar, narrow, shown }) => {
      const { wrapper } = await mountDoor(door, { dockedSidebar }, narrow);

      expect(menuButton(wrapper).exists()).toBe(shown);
    },
  );

  it("follows somebody who hides the sidebar and brings it back", async () => {
    const { wrapper, hassRef } = await mountDoor(door, {
      dockedSidebar: "docked",
    });

    hassRef.value = { ...hassRef.value, dockedSidebar: "always_hidden" };
    await nextTick();
    expect(menuButton(wrapper).exists()).toBe(true);

    hassRef.value = { ...hassRef.value, dockedSidebar: "auto" };
    await nextTick();
    expect(menuButton(wrapper).exists()).toBe(false);
  });

  it.each<[string, Partial<HomeAssistant>]>([
    ["in kiosk mode", { kioskMode: true }],
    [
      "in an app with a sidebar of its own",
      { auth: { external: { config: { hasSidebar: true } } } },
    ],
  ])("is not there %s", async (_where, changes) => {
    const { wrapper } = await mountDoor(
      door,
      { dockedSidebar: "always_hidden", ...changes },
      true,
    );

    expect(menuButton(wrapper).exists()).toBe(false);
  });

  it("asks Home Assistant to open the sidebar", async () => {
    const { wrapper } = await mountDoor(door, {
      dockedSidebar: "always_hidden",
    });
    const toggled = vi.fn();
    // Home Assistant listens around the app, on the panel's element.
    document.body.addEventListener("hass-toggle-menu", toggled, {
      once: true,
    });

    await menuButton(wrapper).trigger("click");

    expect(toggled).toHaveBeenCalledOnce();
  });
});

describe("Spook's panel outside the sidebar", () => {
  it("keeps its way back when the sidebar is hidden", async () => {
    const { hass } = homeAssistant();
    panelIn(hass, null);
    hass.dockedSidebar = "always_hidden";
    const { wrapper } = await mountPanel(hass);

    expect(wrapper.find(BACK).exists()).toBe(true);
    expect(menuButton(wrapper).exists()).toBe(false);
  });
});
