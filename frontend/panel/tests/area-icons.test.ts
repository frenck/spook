/** The icons of areas the panel carries, and the one it falls back on. */
import { icons } from "@iconify-json/mdi";
import { describe, expect, it } from "vitest";
import { AREA_ICON_FALLBACK, AREA_ICONS, areaIcon } from "../src/area-icons";

describe("the icon of an area", () => {
  it("is its own, when the panel carries it", () => {
    expect(areaIcon("mdi:sofa")).toBe("i-mdi-sofa");
  });

  it("is Home Assistant's icon of an area otherwise", () => {
    expect(areaIcon(null)).toBe(AREA_ICON_FALLBACK);
    expect(areaIcon("mdi:rocket-launch")).toBe(AREA_ICON_FALLBACK);
    expect(areaIcon("hass:sofa")).toBe(AREA_ICON_FALLBACK);
    expect(areaIcon("sofa")).toBe(AREA_ICON_FALLBACK);
  });

  it("lists only icons the set has, each once", () => {
    // An old name, like `crib` for `cradle`, is still a name people picked.
    const names = [
      ...Object.keys(icons.icons),
      ...Object.keys(icons.aliases ?? {}),
    ];

    expect(AREA_ICONS.filter((name) => !names.includes(name))).toEqual([]);
    expect(new Set(AREA_ICONS).size).toBe(AREA_ICONS.length);
  });
});
