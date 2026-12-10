/** The icons the build finds in Spook's tools for AI agents. */
import { readFileSync } from "node:fs";
import { icons } from "@iconify-json/mdi";
import { describe, expect, it } from "vitest";
import { agentToolIcons, toolModules } from "../../scripts/agent-tool-icons";
import { iconList } from "../../scripts/spook-icons";

describe("the icons of the tools for AI agents", () => {
  it("are found in every tool, once", () => {
    // A tool whose icon the build cannot read gets the icon for any tool,
    // and nobody notices. The Python tests hold the attribute to the form.
    const modules = toolModules();
    const without = modules.filter(
      (file) =>
        readFileSync(file, "utf8").match(/^ {4}icon = "(mdi|spook):/gm)
          ?.length !== 1,
    );

    expect(modules.length).toBeGreaterThan(200);
    expect(without).toEqual([]);
  });

  it("are all icons the panel can draw", () => {
    // The logos Home Assistant's frontend adds under `mdi:`, like `mdi:matter`,
    // are not in the Material Design Icons the panel carries.
    const { mdi, spook } = agentToolIcons();
    const names = new Set([
      ...Object.keys(icons.icons),
      ...Object.keys(icons.aliases ?? {}),
    ]);
    const spookNames = new Set(iconList().map(({ name }) => name));

    expect(mdi.filter((name) => !names.has(name))).toEqual([]);
    expect(spook.filter((name) => !spookNames.has(name))).toEqual([]);
    expect(mdi.length + spook.length).toBeGreaterThan(100);
  });
});
