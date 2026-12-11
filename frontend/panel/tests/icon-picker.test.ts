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

describe("Material Design Icons while Home Assistant changes", () => {
  /**
   * The files Home Assistant serves right now, which a test swaps, and a
   * module fresh without what an earlier test already loaded.
   */
  const serving = async (files: Record<string, unknown>) => {
    const served = { files };
    const asked: string[] = [];
    const fetchMdi = vi.fn<
      (url: URL | string, init?: RequestInit) => Promise<Response>
    >(async (url) => {
      const file = new URL(url).pathname.replace("/static/mdi/", "");
      asked.push(file);
      return file in served.files
        ? new Response(JSON.stringify(served.files[file]))
        : new Response("", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMdi);
    vi.resetModules();
    const icons = await import("../src/home-assistant-icons");
    return { served, asked, fetchMdi, icons };
  };

  it("follows the index to the new chunks after an update", async () => {
    const { served, asked, icons } = await serving({
      "iconMetadata.json": {
        parts: [{ file: "first-old" }, { start: "m", file: "second-old" }],
      },
      "first-old.json": { hammer: "M3" },
      "second-old.json": { "robot-vacuum": "M5" },
    });
    expect(await icons.drawIcon("mdi:hammer")).toEqual({ path: "M3" });

    // An update: other chunks, and the old ones are gone.
    served.files = {
      "iconMetadata.json": {
        parts: [{ file: "first-new" }, { start: "m", file: "second-new" }],
      },
      "first-new.json": { hammer: "M3" },
      "second-new.json": { "robot-vacuum": "M5-new" },
    };

    // The old index still points at the old chunk, once.
    expect(await icons.drawIcon("mdi:robot-vacuum")).toBeUndefined();
    expect(await icons.drawIcon("mdi:robot-vacuum")).toEqual({
      path: "M5-new",
    });
    expect(asked.filter((file) => file === "iconMetadata.json")).toHaveLength(
      2,
    );
  });

  it("asks once for many icons while offline, and says nothing", async () => {
    const consoleError = vi.spyOn(console, "error");
    const { asked, fetchMdi, icons } = await serving({
      "iconMetadata.json": { parts: [{ file: "first" }] },
    });
    fetchMdi.mockImplementation(async (url) => {
      const file = new URL(url).pathname.replace("/static/mdi/", "");
      asked.push(file);
      if (file === "iconMetadata.json") {
        return new Response(JSON.stringify({ parts: [{ file: "first" }] }));
      }
      throw new TypeError("Failed to fetch");
    });

    const names = Array.from({ length: 20 }, (_, index) => `mdi:icon-${index}`);
    for (const round of [1, 2]) {
      const drawings = await Promise.all(names.map(icons.drawIcon));

      expect(drawings.every((drawing) => drawing === undefined)).toBe(true);
      // Once for the index and once for the chunk, every round.
      expect(asked).toHaveLength(2 * round);
    }
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("gives up on a file that takes too long, and asks again later", async () => {
    const consoleError = vi.spyOn(console, "error");
    const { fetchMdi, icons } = await serving({
      "iconMetadata.json": { parts: [{ file: "first" }] },
      "first.json": { hammer: "M3" },
    });
    // Home Assistant restarts behind a proxy: no answer, ever.
    const late = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValueOnce(late.signal);
    fetchMdi.mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal!.reason),
          );
        }),
    );

    const drawing = icons.drawIcon("mdi:hammer");
    await flushPromises();
    // The whole download, on a phone far from home too.
    expect(timeout).toHaveBeenCalledWith(30_000);

    late.abort(new DOMException("Too slow", "TimeoutError"));
    expect(await drawing).toBeUndefined();
    expect(await icons.drawIcon("mdi:hammer")).toEqual({ path: "M3" });
    expect(consoleError).not.toHaveBeenCalled();
    timeout.mockRestore();
    consoleError.mockRestore();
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

  it("tries a load that failed once more, a little later", async () => {
    vi.useFakeTimers();
    // Home Assistant restarts: the first ask fails, the next one answers.
    const getIcon = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue({ path: "F1" });
    (window as { customIcons?: Record<string, unknown> }).customIcons!.flaky = {
      getIcon,
    };
    try {
      const wrapper = await draw("flaky:bolt");
      expect(wrapper.find("[data-icon-placeholder]").exists()).toBe(true);

      await vi.advanceTimersByTimeAsync(5_000);
      await flushPromises();
      // Once more, and no more: it failed again, the placeholder stays.
      expect(getIcon).toHaveBeenCalledTimes(2);
      expect(wrapper.find("[data-icon-placeholder]").exists()).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(getIcon).toHaveBeenCalledTimes(2);

      // The next time it is drawn, it is asked again, and drawn.
      const next = await draw("flaky:bolt");
      expect(next.find("path").attributes("d")).toBe("F1");
    } finally {
      vi.useRealTimers();
    }
  });

  it("draws a load that failed once it answers the second time", async () => {
    vi.useFakeTimers();
    const getIcon = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue({ path: "F2" });
    (window as { customIcons?: Record<string, unknown> }).customIcons!.flaky = {
      getIcon,
    };
    try {
      const wrapper = await draw("flaky:plug");
      expect(wrapper.find("[data-icon-placeholder]").exists()).toBe(true);

      await vi.advanceTimersByTimeAsync(5_000);
      await flushPromises();

      expect(wrapper.find("path").attributes("d")).toBe("F2");
    } finally {
      vi.useRealTimers();
    }
  });

  it("tries again an icon asked for anew while its try was waiting", async () => {
    vi.useFakeTimers();
    // It fails, is cleared before its try comes, and is picked again: it
    // gets its own try once more.
    const getIcon = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue({ path: "F3" });
    (window as { customIcons?: Record<string, unknown> }).customIcons!.flaky = {
      getIcon,
    };
    try {
      const wrapper = await draw("flaky:lamp");
      await wrapper.setProps({ icon: undefined });
      await flushPromises();
      await wrapper.setProps({ icon: "flaky:lamp" });
      await flushPromises();
      expect(getIcon).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(5_000);
      await flushPromises();

      expect(wrapper.find("path").attributes("d")).toBe("F3");
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the try again to the last ask, not one it replaced", async () => {
    vi.useFakeTimers();
    // The first load is still out when the icon is cleared and picked
    // again. Its failure, coming late, must not use up the new ask's try.
    const pending: ((reason: Error) => void)[] = [];
    let online = false;
    const getIcon = vi.fn(() =>
      pending.length < 2
        ? new Promise((_resolve, reject) => pending.push(reject))
        : online
          ? Promise.resolve({ path: "F4" })
          : Promise.reject(new TypeError("Failed to fetch")),
    );
    (window as { customIcons?: Record<string, unknown> }).customIcons!.flaky = {
      getIcon,
    };
    try {
      const wrapper = await draw("flaky:fan");
      await wrapper.setProps({ icon: undefined });
      await flushPromises();
      await wrapper.setProps({ icon: "flaky:fan" });
      await flushPromises();

      pending[0]!(new TypeError("Failed to fetch"));
      await vi.advanceTimersByTimeAsync(5_000);
      pending[1]!(new TypeError("Failed to fetch"));
      await flushPromises();
      online = true;
      await vi.advanceTimersByTimeAsync(5_000);
      await flushPromises();

      expect(wrapper.find("path").attributes("d")).toBe("F4");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not ask again for an icon its set does not have", async () => {
    vi.useFakeTimers();
    const getIcon = vi.fn().mockResolvedValue(undefined);
    (window as { customIcons?: Record<string, unknown> }).customIcons!.flaky = {
      getIcon,
    };
    try {
      await draw("flaky:nothing");
      await vi.advanceTimersByTimeAsync(60_000);

      expect(getIcon).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("tries again a failed load of an icon its set did not have before", async () => {
    vi.useFakeTimers();
    // The set said it has no such icon, then gained it. The next visit
    // fails to load: that failure gets its try again, like any other.
    const getIcon = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue({ path: "F5" });
    (window as { customIcons?: Record<string, unknown> }).customIcons!.flaky = {
      getIcon,
    };
    try {
      await draw("flaky:heater");
      const wrapper = await draw("flaky:heater");
      expect(getIcon).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(5_000);
      await flushPromises();

      expect(wrapper.find("path").attributes("d")).toBe("F5");
    } finally {
      vi.useRealTimers();
    }
  });

  it("follows a new icon", async () => {
    const wrapper = await draw("mdi:hammer");
    await wrapper.setProps({ icon: "mdi:ghost" });
    await flushPromises();

    expect(wrapper.find("path").attributes("d")).toBe("M2");
  });
});
