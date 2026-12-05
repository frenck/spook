import { describe, expect, it, vi } from "vitest";
import type { LocalizeFunc } from "../src/hass";
import { loadTranslations, localize, translationKey } from "../src/localize";
import { fakeHass } from "./fake-hass";

describe("loadTranslations", () => {
  it("loads the config_panel section of Spook", async () => {
    const hass = fakeHass();

    await loadTranslations(hass);

    expect(hass.loadBackendTranslation).toHaveBeenCalledExactlyOnceWith(
      "config_panel",
      "spook",
    );
  });

  it("hands a second caller the load under way, with its strings", async () => {
    // Home Assistant answers a second request while the first is under way
    // straight away, with the localize from before the strings.
    let finish!: (localize: LocalizeFunc) => void;
    const withStrings: LocalizeFunc = (key) => `<${key}>`;
    const hass = fakeHass({
      loadBackendTranslation: vi
        .fn()
        .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
        .mockResolvedValue(() => ""),
    });

    const first = loadTranslations(hass);
    const second = loadTranslations(hass);
    finish(withStrings);

    expect(await second).toBe(withStrings);
    expect(await first).toBe(withStrings);
    expect(hass.loadBackendTranslation).toHaveBeenCalledOnce();
  });

  it("asks Home Assistant again once a load is done, or failed", async () => {
    const hass = fakeHass({
      loadBackendTranslation: vi
        .fn()
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValue(() => ""),
    });

    await expect(loadTranslations(hass)).rejects.toThrow("offline");
    await loadTranslations(hass);

    expect(hass.loadBackendTranslation).toHaveBeenCalledTimes(2);
  });
});

describe("localize", () => {
  it("looks up the key under Spook's config_panel section", () => {
    const hass = fakeHass();

    expect(localize(hass, "repairs.title", { count: 3 })).toBe(
      "<component.spook.config_panel.repairs.title>",
    );
    expect(hass.localize).toHaveBeenCalledExactlyOnceWith(
      "component.spook.config_panel.repairs.title",
      { count: 3 },
    );
  });
});

describe("translationKey", () => {
  it("gives the full key, for a localize that comes without hass", () => {
    expect(translationKey("automation_actions_feature.run")).toBe(
      "component.spook.config_panel.automation_actions_feature.run",
    );
  });
});
