import type { LocalIconsInspected } from "@spook/shared/websocket/local-icons-inspect";
import { flushPromises, type VueWrapper } from "@vue/test-utils";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  composeRefusalKey,
  drawingsFor,
  readyRecipe,
  recipeIcons,
  suggestName,
} from "../src/icon-composing";
import {
  homeAssistant,
  homeAssistantIcons,
  mountPanel,
} from "./home-assistant";

/** A string of the panel, the way the fake Home Assistant writes it. */
const text = (key: string, values?: Record<string, unknown>) => {
  const full = `component.spook.config_panel.${key}`;
  return values ? `<${full} ${JSON.stringify(values)}>` : `<${full}>`;
};

/** The last of what was asked. */
const last = <Item>(asked: Item[]): Item | undefined => asked[asked.length - 1];

/** Long enough for the preview to be asked, which waits for typing. */
const previewed = async () => {
  await new Promise((resolve) => setTimeout(resolve, 200));
  await flushPromises();
};

const FOLDER: LocalIconsInspected = {
  folder: "spook/icons",
  folder_exists: true,
  icons: [
    { name: "shed", path: "M4 4H20V20H4Z", viewBox: "0 0 24 24" },
    {
      name: "shed-timer",
      path: "M4 4H20V20H4Z",
      viewBox: "0 0 24 24",
      keywords: ["garden"],
      aliases: ["garden-timer"],
      recipe: {
        base: "my:shed",
        steps: [{ type: "badge", badge: "clock", corner: "bottom-right" }],
      },
    },
  ],
  unusable: [],
};

const withFolder = () => {
  const home = homeAssistant();
  home.state.localIcons = structuredClone(FOLDER);
  return home;
};

/** The step menu's item of this name, which opens in a portal. */
const addStep = async (wrapper: VueWrapper, label: string) => {
  await wrapper.find("[data-add-step]").trigger("click");
  await flushPromises();
  const item = [...document.querySelectorAll("[role=menuitem]")].find((found) =>
    found.textContent?.includes(label),
  ) as HTMLElement | undefined;
  expect(item).toBeDefined();
  item!.click();
  await flushPromises();
};

beforeEach(() => {
  homeAssistantIcons();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("what the page works out itself", () => {
  it("waits for a combine that names no icon, and shows the rest", () => {
    expect(
      readyRecipe("mdi:bell", [
        { type: "off" },
        { type: "combine", icon: "", how: "beside" },
      ]),
    ).toEqual({ base: "mdi:bell", steps: [{ type: "off" }] });
    expect(readyRecipe("bell", [])).toBeUndefined();
  });

  it("asks an alert without a corner: it always stands on the right", () => {
    expect(
      readyRecipe("mdi:bell", [
        { type: "badge", badge: "alert", corner: "top-left", light: true },
      ])?.steps,
    ).toEqual([{ type: "badge", badge: "alert", light: true }]);
  });

  it("sends the drawings of every set but yours, which Spook reads itself", async () => {
    const recipe = {
      base: "phu:hue-go",
      steps: [
        { type: "combine" as const, icon: "my:shed", how: "beside" as const },
        { type: "combine" as const, icon: "zig:gone", how: "over" as const },
      ],
    };
    expect(recipeIcons(recipe)).toEqual(["phu:hue-go", "my:shed", "zig:gone"]);

    const drawn = await drawingsFor(recipe, async (icon) =>
      icon === "phu:hue-go"
        ? { path: "M1 1H2", viewBox: "0 0 48 48" }
        : undefined,
    );
    expect(drawn).toEqual({
      "phu:hue-go": { path: "M1 1H2", viewBox: "0 0 48 48" },
    });
  });

  it("names it the way Material Design Icons names its own", () => {
    expect(
      suggestName({
        base: "mdi:bell",
        steps: [{ type: "rotate", angle: 90 }, { type: "off" }],
      }),
    ).toBe("bell-off");
    expect(
      suggestName({
        base: "mdi:home",
        steps: [{ type: "combine", icon: "mdi:fan", how: "beside" }],
      }),
    ).toBe("home-fan");
    expect(
      suggestName({
        base: "hue:bulb_group",
        steps: [{ type: "badge", badge: "arrow-up" }],
      }),
    ).toBe("bulb-group-arrow-up");
  });

  it("has a string for every refusal", () => {
    const strings = JSON.parse(
      readFileSync(
        join(
          import.meta.dirname,
          "../../../custom_components/spook/translations/en.json",
        ),
        "utf8",
      ),
    ) as {
      config_panel: {
        icons_page: { compose: { refusals: Record<string, string> } };
      };
    };
    const codes = Object.keys(
      strings.config_panel.icons_page.compose.refusals,
    ).filter((code) => code !== "unknown");
    for (const code of codes) {
      expect(composeRefusalKey(code)).toBe(
        `icons_page.compose.refusals.${code}`,
      );
    }
    expect(composeRefusalKey("timeout")).toBe(
      "icons_page.compose.refusals.unknown",
    );
  });
});

describe("composing on the Icons tab", () => {
  it("starts from an icon, shows the preview, and saves the recipe", async () => {
    const home = withFolder();
    const { wrapper } = await mountPanel(home.hass, "/icons?compose=mdi:ghost");
    await previewed();

    // The browser draws Material Design Icons too: it sends the path along.
    expect(last(home.state.composeAsked)).toEqual({
      recipe: { base: "mdi:ghost", steps: [] },
      drawings: { "mdi:ghost": { path: "M2" } },
    });
    expect(wrapper.find("[data-compose-preview]").exists()).toBe(true);

    await addStep(wrapper, text("icons_page.compose.steps.off"));
    await previewed();
    expect(last(home.state.composeAsked)?.recipe).toEqual({
      base: "mdi:ghost",
      steps: [{ type: "off" }],
    });
    expect(
      (
        wrapper.find("[data-compose] input[data-name]")
          .element as HTMLInputElement
      ).value,
    ).toBe("ghost-off");

    await wrapper.find("[data-compose] [data-save]").trigger("click");
    await flushPromises();
    expect(home.state.createdIcons).toEqual([
      {
        recipe: { base: "mdi:ghost", steps: [{ type: "off" }] },
        drawings: { "mdi:ghost": { path: "M2" } },
        name: "ghost-off",
        replace: false,
      },
    ]);
  });

  it("says why a recipe makes no icon, next to the steps", async () => {
    const home = withFolder();
    home.state.composeAnswer = {
      refused: {
        code: "unknown_icon",
        placeholders: { icon: "mdi:ghost" },
        message: "No drawing",
      },
    };
    const { wrapper } = await mountPanel(home.hass, "/icons?compose=mdi:ghost");
    await previewed();

    expect(wrapper.find("[data-refused]").text()).toContain(
      text("icons_page.compose.refusals.unknown_icon", { icon: "mdi:ghost" }),
    );
    expect(
      wrapper.find("[data-compose] [data-save]").attributes("disabled"),
    ).toBeDefined();
  });

  it("opens a composed icon of yours again, and saves over it", async () => {
    const home = withFolder();
    const { wrapper } = await mountPanel(
      home.hass,
      "/icons?recompose=shed-timer",
    );
    await previewed();

    expect(last(home.state.composeAsked)).toEqual({
      recipe: {
        base: "my:shed",
        steps: [{ type: "badge", badge: "clock", corner: "bottom-right" }],
      },
    });
    expect(wrapper.find("[data-compose] [data-name-help]").text()).toBe(
      text("icons_page.compose.replacing", { icon: "my:shed-timer" }),
    );

    await wrapper.find("[data-compose] [data-save]").trigger("click");
    await flushPromises();
    expect(last(home.state.createdIcons)).toMatchObject({
      name: "shed-timer",
      replace: true,
      keywords: ["garden"],
    });
  });
});

describe("from an icon's detail", () => {
  it("opens Compose on any icon", async () => {
    const home = withFolder();
    const { wrapper, router } = await mountPanel(
      home.hass,
      "/icons?icon=mdi:ghost",
    );

    const button = document.querySelector<HTMLElement>("[data-compose-from]");
    button!.click();
    await flushPromises();

    expect(router.currentRoute.value.query).toEqual({ compose: "mdi:ghost" });
    await previewed();
    expect(last(home.state.composeAsked)?.recipe).toEqual({
      base: "mdi:ghost",
      steps: [],
    });
    wrapper.unmount();
  });

  it("makes any icon yours as it is, with its words", async () => {
    const home = withFolder();
    const { router } = await mountPanel(home.hass, "/icons?icon=mdi:ghost");

    document.querySelector<HTMLElement>("[data-make-mine]")!.click();
    await previewed();

    const dialog = [...document.querySelectorAll("[role=dialog]")].find(
      (found) =>
        found.textContent?.includes(
          text("icons_page.mine_dialog.title", { icon: "mdi:ghost" }),
        ),
    );
    expect(dialog).toBeDefined();
    // No steps to add: it is the icon as it is.
    expect(dialog!.querySelector("[data-add-step]")).toBeNull();

    dialog!.querySelector<HTMLElement>("[data-save]")!.click();
    await flushPromises();

    expect(home.state.createdIcons).toEqual([
      {
        recipe: { base: "mdi:ghost", steps: [] },
        drawings: { "mdi:ghost": { path: "M2" } },
        name: "ghost",
        replace: false,
        keywords: ["halloween"],
      },
    ]);
    expect(router.currentRoute.value.query).toEqual({ icon: "my:ghost" });
  });

  it("offers to change a composed icon of yours, and says what it is made of", async () => {
    const home = withFolder();
    const { router } = await mountPanel(home.hass, "/icons?icon=my:shed-timer");

    expect(document.querySelector("[data-make-mine]")).toBeNull();
    expect(document.querySelector("[data-recipe-base]")?.textContent).toContain(
      text("icons_page.detail.composed_from", { icon: "my:shed" }),
    );

    document.querySelector<HTMLElement>("[data-recompose]")!.click();
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({
      recompose: "shed-timer",
    });
  });
});
