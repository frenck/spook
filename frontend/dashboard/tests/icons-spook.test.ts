import { describe, expect, it } from "vitest";
import names from "../../../custom_components/spook/icon_sets/spook.json";
import { iconHelpers } from "../src/icon-loader";
import spook from "../src/icons/spook";
import paths from "../src/icons/spook/paths.json";

describe("the spook: icons", () => {
  it("has a path for every name in the list, and nothing else", () => {
    expect(Object.keys(paths).sort()).toEqual(
      names.icons.map((icon) => icon.name).sort(),
    );
  });

  it("keeps its names to lower case words, numbers and hyphens", () => {
    // Numbers for positions, like `window-shutter-25`.
    for (const { name } of names.icons) {
      expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });

  it("draws the ghost from the chunk", async () => {
    const icon = await iconHelpers(spook).getIcon("ghost");

    expect(icon.path).toBe(paths.ghost);
    expect(icon.path).toMatch(/^M/);
  });

  it("gives the picker every icon, with keywords", async () => {
    const list = await iconHelpers(spook).getIconList?.();

    expect(list).toEqual(names.icons);
    expect(list?.every((icon) => icon.keywords?.length)).toBe(true);
  });
});
