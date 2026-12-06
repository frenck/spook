import { flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  browsedIcons,
  columnsFor,
  filterIcons,
  iconSetsOf,
  isIconName,
  tidyIconName,
  tidyKeyword,
  tileAfterKey,
} from "../src/icon-browser";
import { loadIconOptions } from "../src/home-assistant-icons";
import {
  homeAssistant,
  homeAssistantIcons,
  mountPanel,
} from "./home-assistant";

const BOAT = { name: "boat", path: "M2 20h20z", viewBox: "0 0 24 24" };
const SHED = {
  name: "garden-shed",
  path: "M1 1z",
  secondaryPath: "M0 0z",
  viewBox: "0 0 48 48",
};

/** A string of the panel, the way the fake Home Assistant writes it. */
const text = (key: string, values?: Record<string, unknown>) => {
  const full = `component.spook.config_panel.${key}`;
  return values ? `<${full} ${JSON.stringify(values)}>` : `<${full}>`;
};

/** A Home Assistant with two icons in `spook/icons/`, and a file that is none. */
const withOwnIcons = () => {
  const home = homeAssistant();
  home.state.localIcons = {
    folder: "spook/icons",
    folder_exists: true,
    // A copy: a test that renames one changes it.
    icons: structuredClone([BOAT, SHED]),
    unusable: [
      {
        file: "Big Boat.svg",
        icon: "my:big-boat",
        reason: "`Big Boat` is not a name an icon can have",
      },
    ],
  };
  return home;
};

beforeEach(() => {
  homeAssistantIcons();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete (window as { customIcons?: unknown }).customIcons;
  delete (window as { customIconsets?: unknown }).customIconsets;
  document.body.innerHTML = "";
});

describe("the icons of the tab", () => {
  it("has yours first, drawn from the folder, then the sets as the picker lists them", async () => {
    const icons = browsedIcons(await loadIconOptions(), [BOAT, SHED]);

    expect(icons.map((icon) => icon.icon)).toEqual([
      "my:boat",
      "my:garden-shed",
      "spook:ghost",
      "spook:vacuum-ghost",
      "mdi:chart-box",
      "mdi:ghost",
      "mdi:hammer",
      "mdi:math-log",
      "mdi:robot-vacuum",
      "zigzag:zap",
    ]);
    expect(icons[1]).toMatchObject({
      prefix: "my",
      name: "garden-shed",
      drawn: { path: "M1 1z", secondaryPath: "M0 0z", viewBox: "0 0 48 48" },
    });
    // The rest are drawn the way the picker draws them.
    expect(icons[2]!.drawn).toBeUndefined();
  });

  it("counts the sets: Home Assistant's, Spook's and yours first, the rest by prefix", async () => {
    const icons = browsedIcons(await loadIconOptions(), [BOAT]);

    expect(iconSetsOf(icons)).toEqual([
      { prefix: "mdi", count: 5 },
      { prefix: "spook", count: 2 },
      { prefix: "my", count: 1 },
      { prefix: "zigzag", count: 1 },
    ]);
  });

  it("filters by set, and searches like the picker does", async () => {
    const icons = browsedIcons(await loadIconOptions(), [BOAT]);
    const names = (search: string, set?: string) =>
      filterIcons(icons, { search, set }).map((icon) => icon.icon);

    expect(names("ghost")).toEqual([
      "spook:ghost",
      "spook:vacuum-ghost",
      "mdi:ghost",
    ]);
    expect(names("ghost", "mdi")).toEqual(["mdi:ghost"]);
    // By keyword, in any case.
    expect(names("roomba")).toEqual(["mdi:robot-vacuum"]);
    expect(names("", "my")).toEqual(["my:boat"]);
  });

  it("puts as many tiles next to each other as fit, two at least", () => {
    expect(columnsFor(0)).toBe(2);
    expect(columnsFor(200)).toBe(2);
    expect(columnsFor(856)).toBe(8);
    expect(columnsFor(330)).toBe(3);
  });
});

describe("the keys of the grid", () => {
  const grid = { columns: 4, total: 10, page: 2 };

  it("steps with the arrows, a row at a time up and down", () => {
    expect(tileAfterKey("ArrowRight", 0, grid)).toBe(1);
    expect(tileAfterKey("ArrowLeft", 1, grid)).toBe(0);
    expect(tileAfterKey("ArrowDown", 1, grid)).toBe(5);
    expect(tileAfterKey("ArrowUp", 5, grid)).toBe(1);
  });

  it("stays in the first and last row up and down, and never leaves the grid", () => {
    expect(tileAfterKey("ArrowUp", 2, grid)).toBe(2);
    expect(tileAfterKey("ArrowDown", 7, grid)).toBe(7);
    expect(tileAfterKey("ArrowLeft", 0, grid)).toBe(0);
    expect(tileAfterKey("ArrowRight", 9, grid)).toBe(9);
  });

  it("goes to the ends, and a page at a time", () => {
    expect(tileAfterKey("Home", 6, grid)).toBe(0);
    expect(tileAfterKey("End", 1, grid)).toBe(9);
    expect(tileAfterKey("PageDown", 0, grid)).toBe(8);
    expect(tileAfterKey("PageDown", 5, grid)).toBe(9);
    expect(tileAfterKey("PageUp", 9, grid)).toBe(1);
  });

  it("leaves every other key alone", () => {
    expect(tileAfterKey("Enter", 3, grid)).toBeUndefined();
    expect(tileAfterKey("a", 3, grid)).toBeUndefined();
  });
});

describe("the Icons tab", () => {
  it("is a tab of the panel", async () => {
    const { wrapper } = await mountPanel(homeAssistant().hass, "/icons");

    const tab = wrapper.find('[role="tab"][aria-selected="true"]');
    expect(tab.text()).toContain(text("shell.tabs.icons"));
    wrapper.unmount();
  });

  it("counts every icon, and each set", async () => {
    const { wrapper } = await mountPanel(withOwnIcons().hass, "/icons");

    expect(wrapper.find("[data-count]").text()).toBe(
      text("icons_page.count", { count: "10" }),
    );
    const sets = wrapper
      .findAll("[data-sets] button")
      .map((button) => button.text().replace(/\s+/g, " "));
    expect(sets).toEqual([
      `${text("icons_page.all")} 10`,
      "mdi 5",
      "spook 2",
      "my 2",
      "zigzag 1",
    ]);
    expect(wrapper.find('[data-set=""]').attributes("aria-pressed")).toBe(
      "true",
    );
    wrapper.unmount();
  });

  it("asks for your icons only once the tab opens", async () => {
    const home = withOwnIcons();
    const inspected = expect.objectContaining({
      type: "spook/local_icons/inspect",
    });

    const { wrapper, router } = await mountPanel(home.hass, "/");
    expect(home.callWS).not.toHaveBeenCalledWith(inspected);

    await router.push("/icons");
    await flushPromises();
    expect(home.callWS).toHaveBeenCalledWith(inspected);
    wrapper.unmount();
  });

  it("filters by the set in the address", async () => {
    const { wrapper, router } = await mountPanel(withOwnIcons().hass, "/icons");

    await wrapper.find('[data-set="my"]').trigger("click");
    await flushPromises();

    expect(router.currentRoute.value.query.set).toBe("my");
    expect(wrapper.find("[data-count]").text()).toBe(
      text("icons_page.count", { count: "2" }),
    );
    expect(wrapper.find('[data-set="my"]').attributes("aria-pressed")).toBe(
      "true",
    );
    wrapper.unmount();
  });

  it("searches what is typed, a moment later, and keeps it in the address", async () => {
    const { wrapper, router } = await mountPanel(withOwnIcons().hass, "/icons");

    await wrapper.find("#icon-search").setValue("ghost");
    expect(wrapper.find("[data-count]").text()).toBe(
      text("icons_page.count", { count: "10" }),
    );

    await new Promise((resolve) => setTimeout(resolve, 150));
    await flushPromises();
    expect(wrapper.find("[data-count]").text()).toBe(
      text("icons_page.count", { count: "3" }),
    );
    expect(router.currentRoute.value.query.q).toBe("ghost");
    wrapper.unmount();
  });

  it("opens with the search of a link", async () => {
    const { wrapper } = await mountPanel(
      withOwnIcons().hass,
      "/icons?q=nothing-like-it",
    );

    expect(wrapper.find("[data-count]").text()).toBe(
      text("icons_page.no_match"),
    );
    expect(wrapper.find("[data-grid]").exists()).toBe(false);
    wrapper.unmount();
  });

  it("lists the files that cannot be used, with why", async () => {
    const { wrapper } = await mountPanel(withOwnIcons().hass, "/icons");

    const card = wrapper.find("[data-unusable]");
    expect(card.text()).toContain(
      text("icons_page.unusable.title", { count: "1" }),
    );
    const file = card.find('[data-file="Big Boat.svg"]');
    expect(file.text()).toContain("not a name an icon can have");
    expect(file.text()).toContain(
      text("icons_page.unusable.meant", { icon: "my:big-boat" }),
    );
    wrapper.unmount();
  });

  it("says where your own icons go, when there is no folder", async () => {
    const { wrapper } = await mountPanel(homeAssistant().hass, "/icons");

    expect(wrapper.find("[data-unusable]").exists()).toBe(false);
    expect(wrapper.find("[data-no-folder]").text()).toContain(
      text("icons_page.no_folder", { folder: "spook/icons" }),
    );
    wrapper.unmount();
  });

  it("still shows the other sets when your folder cannot be read", async () => {
    const home = homeAssistant();
    home.state.refuseLocalIcons = { code: "unknown_error", message: "No" };

    const { wrapper } = await mountPanel(home.hass, "/icons");

    expect(wrapper.find("[data-problem]").text()).toContain(
      text("icons_page.problems.failed", { folder: "spook/icons" }),
    );
    expect(wrapper.find("[data-count]").text()).toBe(
      text("icons_page.count", { count: "8" }),
    );
    wrapper.unmount();
  });

  it("says when nothing draws your icons outside this page", async () => {
    // No dashboard bundle: no `my:` set in `customIcons`.
    const { wrapper } = await mountPanel(withOwnIcons().hass, "/icons");

    expect(wrapper.find("[data-not-drawn]").exists()).toBe(true);
    wrapper.unmount();
  });

  it("opens an icon from the address: its full name, keywords and both backgrounds", async () => {
    const { wrapper } = await mountPanel(
      withOwnIcons().hass,
      "/icons?icon=mdi:robot-vacuum",
    );
    await flushPromises();

    const name = document.body.querySelector("[data-icon-name]");
    expect(name?.textContent?.trim()).toBe("mdi:robot-vacuum");
    const keywords = [
      ...document.body.querySelectorAll("[data-keywords] li"),
    ].map((item) => item.textContent?.trim());
    expect(keywords).toEqual(["roomba", "cleaning"]);
    expect(document.body.querySelector("[data-on-light]")).not.toBeNull();
    expect(document.body.querySelector("[data-on-dark]")).not.toBeNull();
    wrapper.unmount();
  });

  it("lists a keyword of more words once, not also with hyphens", async () => {
    (
      window as unknown as {
        customIcons: { spook: { getIconList: () => Promise<unknown> } };
      }
    ).customIcons.spook.getIconList = async () => [
      { name: "ghost", keywords: ["heat pump", "heat-pump", "air-to-water"] },
    ];
    const { wrapper } = await mountPanel(
      withOwnIcons().hass,
      "/icons?icon=spook:ghost",
    );
    await flushPromises();

    const keywords = [
      ...document.body.querySelectorAll("[data-keywords] li"),
    ].map((item) => item.textContent?.trim());
    expect(keywords).toEqual(["heat pump", "air-to-water"]);
    wrapper.unmount();
  });

  it("draws your own icon from the folder, with its keywords to change", async () => {
    const { wrapper } = await mountPanel(
      withOwnIcons().hass,
      "/icons?icon=my:garden-shed",
    );
    await flushPromises();

    const drawing = document.body.querySelector(
      "[data-on-light] svg[data-icon-drawing]",
    );
    expect(drawing?.getAttribute("viewBox")).toBe("0 0 48 48");
    expect(
      [...(drawing?.querySelectorAll("path") ?? [])].map((path) =>
        path.getAttribute("d"),
      ),
    ).toEqual(["M0 0z", "M1 1z"]);
    expect(
      document.body.querySelector("[data-local-icon-editor]"),
    ).not.toBeNull();
    expect(document.body.querySelector("[data-keywords-input]")).not.toBeNull();
    wrapper.unmount();
  });

  it("changes nothing of an icon of another set", async () => {
    const { wrapper } = await mountPanel(
      withOwnIcons().hass,
      "/icons?icon=spook:ghost",
    );
    await flushPromises();

    expect(document.body.querySelector("[data-local-icon-editor]")).toBeNull();
    expect(document.body.querySelector("[data-rename-start]")).toBeNull();
    expect(document.body.querySelector("[data-delete]")).toBeNull();
    wrapper.unmount();
  });

  it("searches your own icons by their keywords", async () => {
    const home = withOwnIcons();
    home.state.localIcons.icons[0]!.keywords = ["sailing"];
    const { wrapper } = await mountPanel(home.hass, "/icons?q=sailing&set=my");
    await flushPromises();

    expect(wrapper.find("[data-count]").text()).toBe(
      text("icons_page.count", { count: "1" }),
    );
    wrapper.unmount();
  });

  it("renames your own icon, and keeps it open under its new name", async () => {
    const home = withOwnIcons();
    const { wrapper, router } = await mountPanel(
      home.hass,
      "/icons?icon=my:boat",
    );
    await flushPromises();

    document.body
      .querySelector<HTMLButtonElement>("[data-rename-start]")!
      .click();
    await flushPromises();
    const input = document.body.querySelector<HTMLInputElement>(
      "[data-name-input] input, input[data-name-input]",
    )!;
    input.value = "Sail Boat";
    input.dispatchEvent(new Event("input"));
    await flushPromises();
    document.body.querySelector<HTMLButtonElement>("[data-save-name]")!.click();
    await flushPromises();

    expect(home.hass.callWS).toHaveBeenCalledWith({
      type: "spook/local_icons/update",
      name: "boat",
      new_name: "sail-boat",
    });
    expect(router.currentRoute.value.query.icon).toBe("my:sail-boat");
    expect(
      document.body.querySelector("[data-icon-name]")?.textContent?.trim(),
    ).toBe("my:sail-boat");
    const aliases = document.body.querySelector("[data-aliases]");
    expect(aliases?.textContent).toContain("my:boat");
    wrapper.unmount();
  });

  it("deletes your own icon only after asking", async () => {
    const home = withOwnIcons();
    const { wrapper, router } = await mountPanel(
      home.hass,
      "/icons?icon=my:boat",
    );
    await flushPromises();

    document.body.querySelector<HTMLButtonElement>("[data-delete]")!.click();
    await flushPromises();
    expect(home.hass.callWS).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "spook/local_icons/delete" }),
    );

    document.body.querySelector<HTMLButtonElement>("[data-go]")!.click();
    await flushPromises();

    expect(home.hass.callWS).toHaveBeenCalledWith({
      type: "spook/local_icons/delete",
      name: "boat",
    });
    expect(router.currentRoute.value.query.icon).toBeUndefined();
    expect(home.state.localIcons.icons.map((icon) => icon.name)).toEqual([
      "garden-shed",
    ]);
    wrapper.unmount();
  });

  it("says why a rename was refused", async () => {
    const home = withOwnIcons();
    home.state.refuseLocalIconChange = {
      code: "name_taken",
      message: "There is an icon garden-shed already.",
    };
    const { wrapper } = await mountPanel(home.hass, "/icons?icon=my:boat");
    await flushPromises();

    document.body
      .querySelector<HTMLButtonElement>("[data-rename-start]")!
      .click();
    await flushPromises();
    const input = document.body.querySelector<HTMLInputElement>(
      "[data-name-input] input, input[data-name-input]",
    )!;
    input.value = "garden-shed";
    input.dispatchEvent(new Event("input"));
    await flushPromises();
    document.body.querySelector<HTMLButtonElement>("[data-save-name]")!.click();
    await flushPromises();

    expect(document.body.textContent).toContain(
      text("icons_page.mine.refusals.name_taken"),
    );
    expect(
      document.body.querySelector("[data-icon-name]")?.textContent?.trim(),
    ).toBe("my:boat");
    wrapper.unmount();
  });

  it("copies the full name", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const { wrapper } = await mountPanel(
      withOwnIcons().hass,
      "/icons?icon=spook:ghost",
    );
    await flushPromises();

    document.body.querySelector<HTMLButtonElement>("[data-copy]")!.click();
    await flushPromises();

    expect(writeText).toHaveBeenCalledWith("spook:ghost");
    expect(
      document.body.querySelector("[data-copy]")?.textContent?.trim(),
    ).toBe(text("icons_page.detail.copied"));
    wrapper.unmount();
  });

  it("closes the icon by taking it out of the address", async () => {
    const { wrapper, router } = await mountPanel(
      withOwnIcons().hass,
      "/icons?icon=mdi:ghost&q=ghost",
    );
    await flushPromises();

    await router.replace({ query: { q: "ghost" } });
    await flushPromises();

    expect(document.body.querySelector("[data-icon-name]")).toBeNull();
    expect(router.currentRoute.value.query.q).toBe("ghost");
    wrapper.unmount();
  });
});

describe("names and keywords of your own icons", () => {
  it("turns what is typed into a name an icon can have", () => {
    expect(tidyIconName("Garden Shed")).toBe("garden-shed");
    expect(tidyIconName("  my:Sail_Boat 2 ")).toBe("sail-boat-2");
    expect(tidyIconName("!!!")).toBe("");
    expect(isIconName("garden-shed")).toBe(true);
    expect(isIconName("garden--shed")).toBe(false);
    expect(isIconName("")).toBe(false);
  });

  it("writes a keyword of more words the way the picker finds it", () => {
    expect(tidyKeyword(" Heat  Pump ")).toBe("heat-pump");
    expect(tidyKeyword("boat")).toBe("boat");
  });
});
