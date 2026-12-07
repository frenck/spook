import type { IconUsages } from "@spook/shared/websocket/icons-usages";
import { flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usagesOfOldName } from "../src/icon-usages";
import {
  homeAssistant,
  homeAssistantIcons,
  mountPanel,
} from "./home-assistant";

/** A boat that was a ship and a dinghy before. */
const BOAT = {
  name: "boat",
  path: "M2 20h20z",
  viewBox: "0 0 24 24",
  aliases: ["ship", "dinghy"],
};

/** Only a dashboard still uses the boat as a ship. */
const USAGES: IconUsages = {
  icons: {
    "my:boat": [
      {
        kind: "dashboard",
        id: "lovelace",
        name: "Home",
        edit_url: "/lovelace/garden?edit=1",
        where: "Garden",
        as: "my:ship",
      },
    ],
  },
  not_read: [],
};

const withRenamedBoat = (usages: IconUsages = USAGES) => {
  const home = homeAssistant();
  home.state.localIcons = {
    folder: "spook/icons",
    folder_exists: true,
    icons: structuredClone([BOAT]),
    unusable: [],
  };
  home.state.iconUsages = structuredClone(usages);
  return home;
};

const oldName = (alias: string) =>
  document.body.querySelector(`[data-old-name="${alias}"]`);

beforeEach(() => {
  homeAssistantIcons();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { customIcons?: unknown }).customIcons;
  delete (window as { customIconsets?: unknown }).customIconsets;
  document.body.innerHTML = "";
});

describe("the old names of your own icon", () => {
  it("knows the places that use an old name, whatever follows it", () => {
    const usages = [
      ...USAGES.icons["my:boat"]!,
      { kind: "entity", id: "light.deck", name: "Deck", as: "my:ship:old" },
      { kind: "area", id: "harbour", name: "Harbour" },
    ] as const;

    expect(usagesOfOldName(usages, "my:ship").map((usage) => usage.id)).toEqual(
      ["lovelace", "light.deck"],
    );
    expect(usagesOfOldName(usages, "my:dinghy")).toEqual([]);
  });

  it("removes an old name nothing uses, after a question, and keeps a used one", async () => {
    const home = withRenamedBoat();
    const { wrapper } = await mountPanel(home.hass, "/icons?icon=my:boat");
    await flushPromises();

    // The ship is still used: a count, and no way to remove it.
    expect(
      oldName("ship")?.querySelector("[data-old-name-used]")?.textContent,
    ).toContain('"count":1');
    expect(oldName("ship")?.querySelector("[data-old-name-remove]")).toBeNull();

    oldName("dinghy")!
      .querySelector<HTMLButtonElement>("[data-old-name-remove]")!
      .click();
    await flushPromises();

    // Asked first: nothing written yet.
    expect(home.hass.callWS).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "spook/local_icons/update" }),
    );
    expect(document.body.textContent).toContain(
      "icons_page.mine.old_name_remove_text",
    );

    document.body
      .querySelector<HTMLButtonElement>("[data-go-remove-old-name]")!
      .click();
    await flushPromises();

    expect(home.hass.callWS).toHaveBeenCalledWith({
      type: "spook/local_icons/update",
      name: "boat",
      remove_aliases: ["dinghy"],
    });
    expect(oldName("dinghy")).toBeNull();
    expect(oldName("ship")).not.toBeNull();
    wrapper.unmount();
  });

  it("offers no remove while a dashboard could not be read", async () => {
    const home = withRenamedBoat({ ...USAGES, not_read: ["garden"] });
    const { wrapper } = await mountPanel(home.hass, "/icons?icon=my:boat");
    await flushPromises();

    expect(document.body.querySelector("[data-old-name-remove]")).toBeNull();
    expect(
      document.body.querySelector("[data-old-names-unsure]"),
    ).not.toBeNull();
    wrapper.unmount();
  });

  it("says why when Spook refuses, and keeps the old name", async () => {
    const home = withRenamedBoat();
    home.state.refuseLocalIconChange = {
      code: "old_name_in_use",
      message: "my:dinghy is still used",
    };
    const { wrapper } = await mountPanel(home.hass, "/icons?icon=my:boat");
    await flushPromises();

    oldName("dinghy")!
      .querySelector<HTMLButtonElement>("[data-old-name-remove]")!
      .click();
    await flushPromises();
    document.body
      .querySelector<HTMLButtonElement>("[data-go-remove-old-name]")!
      .click();
    await flushPromises();

    expect(document.body.textContent).toContain(
      "icons_page.mine.refusals.old_name_in_use",
    );
    expect(oldName("dinghy")).not.toBeNull();
    wrapper.unmount();
  });
});
