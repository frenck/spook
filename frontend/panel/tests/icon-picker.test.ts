import { flushPromises, mount } from "@vue/test-utils";
import ui from "@nuxt/ui/vue-plugin";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HomeAssistantIcon from "../src/components/HomeAssistantIcon.vue";
import {
  canDraw,
  drawIcon,
  loadIconOptions,
  searchIcons,
} from "../src/home-assistant-icons";
import { homeAssistantIcons } from "./home-assistant";

beforeEach(() => {
  homeAssistantIcons();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { customIcons?: unknown }).customIcons;
  delete (window as { customIconsets?: unknown }).customIconsets;
});

describe("the icons to pick from", () => {
  it("lists Spook's first, then Material Design Icons, then the other sets", async () => {
    const icons = (await loadIconOptions()).map((option) => option.icon);

    expect(icons).toEqual([
      "spook:ghost",
      "spook:vacuum-ghost",
      "mdi:chart-box",
      "mdi:ghost",
      "mdi:hammer",
      "mdi:math-log",
      "mdi:robot-vacuum",
      "zigzag:zap",
    ]);
  });

  it("leaves out a set whose list fails, and only that one", async () => {
    const icons = (await loadIconOptions()).map((option) => option.icon);

    expect(icons.some((icon) => icon.startsWith("broken:"))).toBe(false);
    expect(icons).toContain("zigzag:zap");
  });

  it("finds an icon by a keyword, in any case", async () => {
    const options = await loadIconOptions();

    expect(searchIcons(options, "ROOMBA").map((option) => option.icon)).toEqual(
      ["mdi:robot-vacuum"],
    );
  });

  it("puts what matches by name before what matches by keyword", async () => {
    const options = await loadIconOptions();

    expect(searchIcons(options, "vacuum").map((option) => option.icon)).toEqual(
      ["spook:vacuum-ghost", "mdi:robot-vacuum"],
    );
    expect(searchIcons(options, "ghost").map((option) => option.icon)).toEqual([
      "spook:ghost",
      "spook:vacuum-ghost",
      "mdi:ghost",
    ]);
    // By keyword: Spook's ghost says "boo".
    expect(searchIcons(options, "boo").map((option) => option.icon)).toEqual([
      "spook:ghost",
    ]);
  });

  it("wants every word, in the name or a keyword", async () => {
    const options = await loadIconOptions();

    expect(
      searchIcons(options, "cleaning robot").map((option) => option.icon),
    ).toEqual(["mdi:robot-vacuum"]);
  });

  it("lists everything when nothing is typed", async () => {
    const options = await loadIconOptions();

    expect(searchIcons(options, "  ")).toBe(options);
  });
});

describe("drawing an icon", () => {
  it("draws Material Design Icons from the chunk Home Assistant would", async () => {
    expect(await drawIcon("mdi:hammer")).toEqual({ path: "M3" });
    expect(await drawIcon("mdi:robot-vacuum")).toEqual({ path: "M5" });
    // An old name for the same set.
    expect(await drawIcon("hass:ghost")).toEqual({ path: "M2" });
  });

  it("asks for the list and the index again, not the chunks", async () => {
    // Fresh, without what an earlier test already loaded.
    vi.resetModules();
    const { fetchMdi } = homeAssistantIcons();
    const fresh = await import("../src/home-assistant-icons");

    await fresh.loadIconOptions();
    await fresh.drawIcon("mdi:hammer");

    // Cached for a month, and after an update of Home Assistant the index
    // would point at chunks that are gone. Only the chunks have a hash.
    const asked = Object.fromEntries(
      fetchMdi.mock.calls.map(([url, init]) => [
        new URL(url).pathname.replace("/static/mdi/", ""),
        (init as RequestInit | undefined)?.cache,
      ]),
    );
    expect(asked["iconList.json"]).toBe("no-cache");
    expect(asked["iconMetadata.json"]).toBe("no-cache");
    const chunks = Object.entries(asked).filter(
      ([file]) => file !== "iconList.json" && file !== "iconMetadata.json",
    );
    expect(chunks.length).toBeGreaterThan(0);
    for (const [, cache] of chunks) {
      expect(cache).toBe("default");
    }
  });

  it("draws any set Home Assistant has, also one that lists nothing", async () => {
    expect(await drawIcon("spook:ghost")).toEqual({
      path: "S-ghost",
      viewBox: "0 0 48 48",
    });
    expect(await drawIcon("phu:hue-go")).toEqual({ path: "P-hue-go" });
  });

  it("takes no name from what every object has", async () => {
    expect(await drawIcon("mdi:constructor")).toBeUndefined();
    expect(await drawIcon("mdi:__proto__")).toBeUndefined();
    expect(canDraw("constructor:ghost")).toBe(false);
    expect(canDraw("toString:ghost")).toBe(false);
  });

  it("draws a set registered the older way, and lists none of it", async () => {
    expect(canDraw("old:clock")).toBe(true);
    expect(await drawIcon("old:clock")).toEqual({ path: "O-clock" });
    // In both: the one in `customIcons`.
    expect(await drawIcon("phu:hue-go")).toEqual({ path: "P-hue-go" });

    const icons = (await loadIconOptions()).map((option) => option.icon);
    expect(icons.some((icon) => icon.startsWith("old:"))).toBe(false);
  });

  it("draws nothing for what is no icon it has", async () => {
    expect(await drawIcon("mdi:no-such-icon")).toBeUndefined();
    expect(await drawIcon("broken:anything")).toBeUndefined();
    expect(await drawIcon("nope:hammer")).toBeUndefined();
  });

  it.each([
    ["mdi:hammer", true],
    ["spook:ghost", true],
    ["phu:hue-go", true],
    ["nope:hammer", false],
    ["legacy-bell", false],
    ["", false],
    [undefined, false],
  ])("can draw %j: %j", (icon, expected) => {
    expect(canDraw(icon)).toBe(expected);
  });
});

describe("the icon", () => {
  const draw = async (icon: string | undefined) => {
    const wrapper = mount(HomeAssistantIcon, {
      props: { icon },
      global: { plugins: [ui] },
    });
    await flushPromises();
    return wrapper;
  };

  it("draws the path, as a picture only", async () => {
    const wrapper = await draw("spook:ghost");

    const svg = wrapper.find("svg[data-icon-drawing]");
    expect(svg.attributes("viewBox")).toBe("0 0 48 48");
    expect(svg.attributes("aria-hidden")).toBe("true");
    expect(svg.find("path").attributes("d")).toBe("S-ghost");
    expect(wrapper.text()).toBe("");
  });

  it.each([["nope:hammer"], ["legacy-bell"], [""], [undefined]])(
    "shows a placeholder for %j, never the text",
    async (icon) => {
      const wrapper = await draw(icon);

      expect(wrapper.find("[data-icon-placeholder]").exists()).toBe(true);
      expect(wrapper.find("svg[data-icon-drawing]").exists()).toBe(false);
      expect(wrapper.text()).toBe("");
    },
  );

  it("shows a placeholder for an icon its set does not have", async () => {
    const wrapper = await draw("mdi:no-such-icon");

    expect(wrapper.find("[data-icon-placeholder]").exists()).toBe(true);
  });

  it("follows a new icon", async () => {
    const wrapper = await draw("mdi:hammer");
    await wrapper.setProps({ icon: "mdi:ghost" });
    await flushPromises();

    expect(wrapper.find("path").attributes("d")).toBe("M2");
  });
});
