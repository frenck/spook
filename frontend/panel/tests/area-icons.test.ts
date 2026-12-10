import { icons } from "@iconify-json/mdi";
import { flushPromises, mount } from "@vue/test-utils";
import ui from "@nuxt/ui/vue-plugin";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { homeAssistantIcons } from "./home-assistant";

// Each test starts with a session of its own: nothing drawn before.
const fresh = async () => {
  vi.resetModules();
  const { areaIcon, AREA_ICON_FALLBACK } = await import("../src/area-icons");
  const { default: XrayIcon } =
    await import("../src/components/xray/XrayIcon.vue");
  const draw = (icon: string | null) =>
    mount(XrayIcon, {
      props: { name: areaIcon(icon) },
      global: { plugins: [ui] },
    });
  return { draw, AREA_ICON_FALLBACK };
};

let fetchMdi: ReturnType<typeof homeAssistantIcons>["fetchMdi"];

beforeEach(() => {
  ({ fetchMdi } = homeAssistantIcons());
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { customIcons?: unknown }).customIcons;
  delete (window as { customIconsets?: unknown }).customIconsets;
});

const pathOf = (wrapper: ReturnType<typeof mount>) =>
  wrapper.find("[data-icon-drawing] path").attributes("d");

const fallbackOf = (wrapper: ReturnType<typeof mount>) =>
  wrapper.find("[data-icon-placeholder]");

const fallbackPath = (wrapper: ReturnType<typeof mount>) =>
  wrapper.find("svg path").attributes("d");

/** What the panel's own icon of this name, like `i-mdi-sofa`, draws. */
const pathOfIcon = (name: string) =>
  /d="([^"]+)"/.exec(icons.icons[name.replace("i-mdi-", "")]!.body)![1];

describe("the icon of an area", () => {
  it("draws any Material Design Icon, from Home Assistant's own files", async () => {
    const { draw } = await fresh();
    const wrapper = draw("mdi:rocket-launch");
    await flushPromises();

    expect(pathOf(wrapper)).toBe("M6");
    // As big as its text, like the panel's own icons, where no class sizes
    // it: the rows of the list size their icon by the font.
    const drawing = wrapper.find("[data-icon-drawing]");
    expect(drawing.attributes("width")).toBe("1em");
    expect(drawing.attributes("height")).toBe("1em");
  });

  it("draws an icon of another set Home Assistant has, like Spook's", async () => {
    const { draw } = await fresh();
    const wrapper = draw("spook:ghost");
    await flushPromises();

    expect(pathOf(wrapper)).toBe("S-ghost");
  });

  it("draws Home Assistant's icon for an area for a set it does not have", async () => {
    const { draw, AREA_ICON_FALLBACK } = await fresh();
    const wrapper = draw("nope:sofa");
    await flushPromises();

    expect(wrapper.find("[data-icon-drawing]").exists()).toBe(false);
    expect(fallbackOf(wrapper).exists()).toBe(true);
    expect(fallbackPath(wrapper)).toBe(pathOfIcon(AREA_ICON_FALLBACK));
  });

  it("draws Home Assistant's icon for an area without one", async () => {
    const { draw, AREA_ICON_FALLBACK } = await fresh();
    const wrapper = draw(null);
    await flushPromises();

    expect(wrapper.find("[data-icon-drawing]").exists()).toBe(false);
    expect(fallbackPath(wrapper)).toBe(pathOfIcon(AREA_ICON_FALLBACK));
  });

  it("draws an icon it drew before in the first frame, without asking again", async () => {
    const { draw } = await fresh();
    draw("mdi:rocket-launch");
    await flushPromises();
    const asked = fetchMdi.mock.calls.length;

    // Coming back to the page: drawn before anything settles.
    const again = draw("mdi:rocket-launch");

    expect(again.find("[data-icon-loading]").exists()).toBe(false);
    expect(pathOf(again)).toBe("M6");
    await flushPromises();
    expect(fetchMdi.mock.calls.length).toBe(asked);
  });

  it("falls back on a failed fetch, and asks again on the next visit", async () => {
    const { draw } = await fresh();
    const restarting = fetchMdi.getMockImplementation()!;
    fetchMdi.mockImplementation(async () => new Response("", { status: 502 }));

    const failed = draw("mdi:rocket-launch");
    await flushPromises();

    expect(failed.find("[data-icon-loading]").exists()).toBe(false);
    expect(fallbackOf(failed).exists()).toBe(true);

    // Home Assistant is back.
    fetchMdi.mockImplementation(restarting);
    const next = draw("mdi:rocket-launch");
    await flushPromises();

    expect(pathOf(next)).toBe("M6");
  });

  it("keeps an icon it drew when asking again fails", async () => {
    const { draw } = await fresh();
    draw("spook:ghost");
    await flushPromises();
    (window as { customIcons?: Record<string, unknown> }).customIcons!.spook = {
      getIcon: async () => {
        throw new Error("Restarting");
      },
    };

    const again = draw("spook:ghost");
    await flushPromises();

    expect(pathOf(again)).toBe("S-ghost");
  });
});
