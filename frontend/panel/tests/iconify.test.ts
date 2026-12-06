import type { IconifyIcon } from "@spook/shared/websocket/iconify-icon";
import type { IconifySet } from "@spook/shared/websocket/iconify-sets";
import { flushPromises } from "@vue/test-utils";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { licencesOf, refusalKey, setsToSearch } from "../src/iconify";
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

const LUCIDE: IconifySet = {
  prefix: "lucide",
  name: "Lucide",
  total: 2177,
  license: "ISC",
  license_url: "https://github.com/lucide-icons/lucide/blob/main/LICENSE",
  author: "Lucide Contributors",
};
const MDI: IconifySet = {
  prefix: "mdi",
  name: "Material Design Icons",
  total: 7447,
  license: "Apache 2.0",
  author: "Pictogrammers",
};
const TABLER: IconifySet = {
  prefix: "tabler",
  name: "Tabler Icons",
  total: 6000,
  license: "MIT",
  author: "Paweł Kuna",
};
const PHOSPHOR: IconifySet = { ...TABLER, prefix: "ph", name: "Phosphor" };

const HEATER: IconifyIcon = {
  icon: "lucide:heater",
  set: LUCIDE,
  name: "heater",
  taken: false,
  keywords: ["heater", "heat-pump"],
  cleaned: {
    path: "M4 4H20V20H4Z",
    viewBox: "0 0 24 24",
    fitted: false,
    size: 120,
    notes: [{ code: "outlined", placeholders: {} }],
    original: [],
  },
};

/** A Home Assistant that answers like Iconify does, through Spook. */
const withIconify = () => {
  const home = homeAssistant();
  home.state.localIcons = {
    folder: "spook/icons",
    folder_exists: true,
    icons: [{ name: "radiator", path: "M2 20h20z", viewBox: "0 0 24 24" }],
    unusable: [],
  };
  home.state.iconifySets = [LUCIDE, MDI, TABLER, PHOSPHOR];
  home.state.iconifyPages = [
    {
      icons: [
        {
          icon: "lucide:heater",
          set: "Lucide",
          license: "ISC",
          path: "M4 4H20V20H4Z",
        },
        {
          icon: "line-md:heater",
          set: "Material Line Icons",
          license: "MIT",
          refused: { code: "dashes", placeholders: {}, message: "Dashes." },
        },
      ],
      more: true,
    },
    {
      icons: [
        {
          icon: "mdi:radiator",
          set: "Material Design Icons",
          license: "Apache 2.0",
          path: "M2 22v-8z",
        },
      ],
      more: false,
    },
  ];
  home.state.iconifyIcons = {
    "lucide:heater": HEATER,
    "mdi:radiator": {
      ...HEATER,
      icon: "mdi:radiator",
      set: MDI,
      name: "mdi-radiator",
      keywords: ["radiator"],
    },
  };
  return home;
};

/** The last question Spook was asked about Iconify. */
const lastAsked = (home: ReturnType<typeof homeAssistant>) =>
  home.state.iconifyAsked[home.state.iconifyAsked.length - 1];

const search = async (
  wrapper: Awaited<ReturnType<typeof mountPanel>>["wrapper"],
  words: string,
) => {
  await wrapper.find("input[data-iconify-query]").setValue(words);
  await wrapper.find("[data-iconify] form").trigger("submit");
  await flushPromises();
};

beforeEach(() => {
  homeAssistantIcons();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("what the page works out itself", () => {
  it("lists the licences, the most used first", () => {
    expect(licencesOf([LUCIDE, MDI, TABLER, PHOSPHOR])).toEqual([
      "MIT",
      "Apache 2.0",
      "ISC",
    ]);
  });

  it("searches one set, the sets of a licence, or leaves it to Spook", () => {
    const sets = [LUCIDE, MDI, TABLER, PHOSPHOR];

    expect(setsToSearch(sets, { set: "mdi", license: "MIT" })).toEqual(["mdi"]);
    expect(setsToSearch(sets, { license: "MIT" })).toEqual(["tabler", "ph"]);
    expect(setsToSearch(sets, {})).toBeUndefined();
  });

  it("says Iconify not answering apart from what the cleaner refused", () => {
    expect(refusalKey("iconify_unreachable")).toBe(
      "icons_page.iconify.errors.iconify_unreachable",
    );
    expect(refusalKey("dashes")).toBe("icons_page.upload.refusals.dashes");
  });

  it("says asking failed for any other error, never nothing at all", () => {
    expect(refusalKey("timeout")).toBe("icons_page.iconify.errors.unknown");
    expect(refusalKey("unknown")).toBe("icons_page.iconify.errors.unknown");
  });

  it("has a string for every refusal and every error", () => {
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
        icons_page: {
          upload: { refusals: Record<string, string> };
          iconify: { errors: Record<string, string> };
        };
      };
    };
    const page = strings.config_panel.icons_page;

    // Iconify hands out drawings, never a picture to trace.
    const drawingCodes = Object.keys(page.upload.refusals).filter(
      (code) => !code.startsWith("picture_"),
    );
    for (const code of drawingCodes) {
      expect(refusalKey(code)).toBe(`icons_page.upload.refusals.${code}`);
    }
    for (const code of Object.keys(page.iconify.errors)) {
      expect(refusalKey(code)).toBe(`icons_page.iconify.errors.${code}`);
    }
  });
});

describe("taking an icon from Iconify", () => {
  it("asks Iconify nothing until somebody searches", async () => {
    const home = withIconify();
    const { wrapper } = await mountPanel(home.hass, "/icons");

    expect(home.state.iconifyAsked).toEqual([]);
    expect(wrapper.find("[data-iconify-privacy]").text()).toBe(
      text("icons_page.iconify.privacy"),
    );
    expect(wrapper.find("[data-iconify-filters]").exists()).toBe(false);
  });

  it("shows what it found, with its licence, and a refused one greyed out with why", async () => {
    const home = withIconify();
    const { wrapper } = await mountPanel(home.hass, "/icons");

    await search(wrapper, "  heater ");

    expect(home.state.iconifyAsked).toEqual([
      { type: "spook/iconify/sets" },
      { type: "spook/iconify/search", query: "heater", page: 0 },
    ]);
    const heater = wrapper.find('[data-iconify-result="lucide:heater"]');
    expect(heater.find("path").attributes("d")).toBe("M4 4H20V20H4Z");
    expect(heater.text()).toContain("ISC");

    const dashed = wrapper.find('[data-iconify-result="line-md:heater"]');
    expect(dashed.attributes("data-refused")).toBe("dashes");
    expect(dashed.attributes("title")).toBe(
      text("icons_page.upload.refusals.dashes", {}),
    );
    expect(dashed.text()).toContain(text("icons_page.iconify.cannot"));
  });

  it("brings the next page below the first", async () => {
    const home = withIconify();
    const { wrapper } = await mountPanel(home.hass, "/icons");
    await search(wrapper, "heater");

    await wrapper.find("[data-iconify-more]").trigger("click");
    await flushPromises();

    expect(
      wrapper
        .findAll("[data-iconify-result]")
        .map((tile) => tile.attributes("data-iconify-result")),
    ).toEqual(["lucide:heater", "line-md:heater", "mdi:radiator"]);
    expect(wrapper.find("[data-iconify-more]").exists()).toBe(false);
  });

  it("searches the sets of the licence picked", async () => {
    const home = withIconify();
    const { wrapper } = await mountPanel(home.hass, "/icons");
    await search(wrapper, "heater");

    const filters = wrapper.findComponent({ name: "IconifySearch" });
    (filters.vm as unknown as { license: string }).license = "MIT";
    await flushPromises();

    expect(lastAsked(home)).toEqual({
      type: "spook/iconify/search",
      query: "heater",
      page: 0,
      sets: ["tabler", "ph"],
    });
  });

  it("saves the one picked under its name, with its keywords", async () => {
    const home = withIconify();
    const { wrapper } = await mountPanel(home.hass, "/icons");
    await search(wrapper, "heat pump");

    await wrapper
      .find('[data-iconify-result="lucide:heater"]')
      .trigger("click");
    await flushPromises();

    const pick = wrapper.find('[data-iconify-pick="lucide:heater"]');
    expect(lastAsked(home)).toEqual({
      type: "spook/iconify/icon",
      icon: "lucide:heater",
      query: "heat pump",
    });
    expect(pick.find("[data-iconify-license]").text()).toBe(
      text("icons_page.iconify.license", { license: "ISC" }),
    );
    expect(pick.find("[data-iconify-license-link]").attributes("href")).toBe(
      LUCIDE.license_url,
    );
    expect(pick.findAll("[data-cleaned]")).toHaveLength(2);
    expect(pick.find('[data-note="outlined"]').exists()).toBe(true);

    await pick.find("[data-save]").trigger("click");
    await flushPromises();

    expect(home.state.createdIcons).toEqual([
      {
        iconify: "lucide:heater",
        name: "heater",
        replace: false,
        keywords: ["heater", "heat-pump"],
      },
    ]);
    expect(wrapper.find("[data-iconify-pick]").exists()).toBe(false);
  });

  it("never saves over an icon of the same name", async () => {
    const home = withIconify();
    home.state.iconifyIcons["lucide:heater"] = { ...HEATER, name: "radiator" };
    const { wrapper } = await mountPanel(home.hass, "/icons");
    await search(wrapper, "heater");

    await wrapper
      .find('[data-iconify-result="lucide:heater"]')
      .trigger("click");
    await flushPromises();

    const pick = wrapper.find("[data-iconify-pick]");
    expect(pick.find("[data-name-help]").text()).toBe(
      text("icons_page.iconify.taken", { icon: "my:radiator" }),
    );
    expect(pick.find("[data-save]").attributes("disabled")).toBeDefined();
  });

  it("says why a refused one cannot be taken, instead of a save", async () => {
    const home = withIconify();
    const { wrapper } = await mountPanel(home.hass, "/icons");
    await search(wrapper, "heater");

    await wrapper
      .find('[data-iconify-result="line-md:heater"]')
      .trigger("click");
    await flushPromises();

    const picked = wrapper.find("[data-iconify-picked]");
    expect(picked.find("[data-refused]").exists()).toBe(true);
    expect(picked.find("[data-save]").exists()).toBe(false);
    expect(lastAsked(home)?.type).toBe("spook/iconify/search");
  });

  it("says so when Iconify cannot be reached, and the rest of the tab works", async () => {
    const home = withIconify();
    home.state.refuseIconify = {
      code: "iconify_unreachable",
      message: "Iconify cannot be reached.",
    };
    const { wrapper } = await mountPanel(home.hass, "/icons");

    await search(wrapper, "heater");

    expect(wrapper.find("[data-iconify-problem]").text()).toContain(
      text("icons_page.iconify.errors.iconify_unreachable"),
    );
    expect(wrapper.find("[data-uploads]").exists()).toBe(true);
    expect(wrapper.find("input[data-search]").exists()).toBe(true);
  });
});

describe("the detail of an icon taken from Iconify", () => {
  it("says where it came from, its licence and who made it", async () => {
    const home = withIconify();
    home.state.localIcons.icons = [
      {
        name: "heater",
        path: "M2 20h20z",
        viewBox: "0 0 24 24",
        origin: {
          source: "iconify:lucide:heater",
          license: "ISC",
          license_url: LUCIDE.license_url,
          author: "Lucide Contributors",
        },
      },
    ];

    const { wrapper } = await mountPanel(home.hass, "/icons?icon=my:heater");

    const origin = document.body.querySelector("[data-origin]");
    expect(
      origin?.querySelector("[data-origin-source]")?.textContent?.trim(),
    ).toBe("iconify:lucide:heater");
    expect(
      origin?.querySelector("[data-origin-license] a")?.getAttribute("href"),
    ).toBe(LUCIDE.license_url);
    expect(
      origin?.querySelector("[data-origin-author]")?.textContent?.trim(),
    ).toBe("Lucide Contributors");
    wrapper.unmount();
  });
});
