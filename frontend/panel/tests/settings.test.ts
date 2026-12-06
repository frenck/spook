import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { homeAssistant, mountPanel } from "./home-assistant";

const scrolled: Element[] = [];

beforeEach(() => {
  scrolled.length = 0;
  // jsdom lays nothing out, and has no scrolling to do.
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
});

afterEach(() => {
  document.body.innerHTML = "";
  delete (Element.prototype as Partial<Element>).scrollIntoView;
  vi.restoreAllMocks();
});

// The settings count the pages that have them open: each page goes before
// the next test.
enableAutoUnmount(afterEach);

describe("the Settings page", () => {
  it("has my settings, what I skip, the sidebar and this browser, in that order", async () => {
    const { hass } = homeAssistant();

    const { wrapper } = await mountPanel(hass, "/settings");

    expect(
      wrapper
        .findAll("[data-section]")
        .map((s) => s.attributes("data-section")),
    ).toEqual(["spook", "skipped", "sidebar", "browser"]);
    expect(
      wrapper
        .findAll("[data-jump-to]")
        .map((j) => j.attributes("data-jump-to")),
    ).toEqual(["spook", "skipped", "sidebar", "browser"]);
  });

  it.each([
    ["/timeline?days=7", "/home/timeline?days=7", "home"],
    ["/repairs?rule=one", "/repairs/findings?rule=one", "repairs"],
    ["/rules?rule=one", "/repairs/checks?rule=one", "repairs"],
    ["/things", "/repairs/things", "repairs"],
    ["/icons?clean=one.svg", "/tools/icons?clean=one.svg", "tools"],
    ["/sessions", "/tools/sessions", "tools"],
    ["/sidebar?from=link", "/settings?from=link&section=sidebar", "settings"],
  ])(
    "opens the bookmark %s in its group",
    async (bookmark, destination, group) => {
      const { wrapper, router } = await mountPanel(
        homeAssistant().hass,
        bookmark,
      );
      expect(router.currentRoute.value.fullPath).toBe(destination);
      expect(wrapper.findAll("[role=tab]")).toHaveLength(5);
      expect(wrapper.find("[role=tab][aria-selected=true]").text()).toContain(
        `shell.tabs.${group}`,
      );
      expect(wrapper.text()).not.toContain("shell.greeting");
    },
  );

  it("opens on the part a link asks for, its heading in focus", async () => {
    const { hass } = homeAssistant();

    await mountPanel(hass, "/settings?section=browser");

    const part = document.querySelector('[data-section="browser"]');
    expect(scrolled).toContain(part);
    expect(document.activeElement).toBe(part?.querySelector("h2"));
  });

  it("goes to a part when it is selected, and puts it in the address", async () => {
    const { hass } = homeAssistant();
    const { wrapper, router } = await mountPanel(hass, "/settings");

    await wrapper.find('[data-jump-to="skipped"]').trigger("click");
    await flushPromises();

    expect(router.currentRoute.value.fullPath).toBe(
      "/settings?section=skipped",
    );
    expect(scrolled[scrolled.length - 1]).toBe(
      document.querySelector('[data-section="skipped"]'),
    );
  });

  it("goes there again when the part in the address is selected again", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/settings?section=skipped");
    scrolled.length = 0;

    await wrapper.find('[data-jump-to="skipped"]').trigger("click");

    expect(scrolled).toEqual([
      document.querySelector('[data-section="skipped"]'),
    ]);
  });

  it("leaves a click with a modifier to the browser, for a new tab", async () => {
    const { hass } = homeAssistant();
    const { wrapper, router } = await mountPanel(hass, "/settings");

    const link = wrapper.find('[data-jump-to="browser"]');
    expect(link.attributes("href")).toBe("/settings?section=browser");
    await link.trigger("click", { ctrlKey: true });
    await flushPromises();

    expect(router.currentRoute.value.fullPath).toBe("/settings");
    expect(scrolled).toEqual([]);
  });

  it("ignores a part it does not have", async () => {
    const { hass } = homeAssistant();

    const { wrapper } = await mountPanel(hass, "/settings?section=attic");

    expect(wrapper.find("[data-section]").exists()).toBe(true);
    expect(scrolled).toEqual([]);
  });
});
