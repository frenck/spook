// @vitest-environment node
/**
 * The icons the panel's code names are in the panel.
 *
 * Nuxt UI bundles the icons it finds in the code. One it misses, Iconify
 * asks of its API on the internet, and offline draws as nothing, without a
 * word in the build. So this reads the code the way a person does, every
 * `.vue` and `.ts` file, and asks the build's own icon module what it
 * carries.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import radioGateway from "virtual:spook-icon/radio-gateway";
import type { Plugin, ResolvedConfig } from "vite";
import { describe, expect, it } from "vitest";
import { spookIcon } from "../../scripts/spook-icons";
import { deviceIcon } from "../src/xray-area-icons";
import viteConfig from "../vite.config";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = join(root, "src");

/** Every `i-mdi-` name written out in the panel's code. */
function namedInCode(): Set<string> {
  const names = new Set<string>();
  for (const file of readdirSync(source, {
    recursive: true,
    encoding: "utf8",
  }).filter((file) => /\.(vue|ts)$/.test(file))) {
    const code = readFileSync(join(source, file), "utf8");
    for (const [, name] of code.matchAll(
      /(?<![\w-])i-mdi-([a-z0-9]+(?:-[a-z0-9]+)*)(?![\w-])/g,
    )) {
      names.add(`mdi:${name}`);
    }
  }
  return names;
}

/** Every icon the build's `virtual:nuxt-ui-icons` hands to Iconify. */
async function bundled(): Promise<Set<string>> {
  // Unknown, not `PluginOption`: TypeScript gives up flattening that one.
  const plugins = ([viteConfig.plugins] as unknown[]).flat(
    Infinity,
  ) as Plugin[];
  const icons = plugins.find((plugin) => plugin.name === "nuxt:ui:icons");
  if (!icons) {
    throw new Error("Nuxt UI's icon plugin is not in the panel's config");
  }

  const hooks = icons as unknown as {
    configResolved: (config: Partial<ResolvedConfig>) => void;
    load: (id: string) => Promise<string>;
  };
  hooks.configResolved({ root, command: "build" });
  const code = await hooks.load.call({}, "virtual:nuxt-ui-icons");

  const module = (await import(
    /* @vite-ignore */ `data:text/javascript,${encodeURIComponent(code)}`
  )) as { init: (add: (name: string) => void) => void };
  const names = new Set<string>();
  module.init((name) => names.add(name));
  return names;
}

describe("the panel's icons", () => {
  it("carries every icon its code names, in a page or not", async () => {
    const carried = await bundled();

    expect([...namedInCode()].filter((name) => !carried.has(name))).toEqual([]);
  });
});

describe("one icon of Spook's own set", () => {
  const load = (name: string): string => {
    const plugin = spookIcon();
    const id = (plugin.resolveId as (id: string) => string)(
      `virtual:spook-icon/${name}`,
    );
    const context = {
      addWatchFile: () => {},
      error: (message: string) => {
        throw new Error(message);
      },
    };
    return (plugin.load as (this: unknown, id: string) => string).call(
      context,
      id,
    );
  };

  it("is its path, and nothing else of its family", async () => {
    const { "radio-gateway": path } = (
      await import("../../dashboard/src/icons/spook/computing.json")
    ).default as Record<string, string>;

    expect(radioGateway).toBe(path);
    expect(load("radio-gateway")).toBe(
      `export default ${JSON.stringify(path)};`,
    );
  });

  it("fails the build when the set does not have it", () => {
    expect(() => load("no-such-icon")).toThrow(
      "spook:no-such-icon is not an icon of the set",
    );
  });

  it("pictures a device where the set draws the thing itself", () => {
    const hub = deviceIcon({ kind: "hub", domain: "light" });
    const valve = deviceIcon({ kind: "device", domain: "valve" });

    expect(typeof hub).not.toBe("string");
    expect(typeof valve).not.toBe("string");
    expect(deviceIcon({ kind: "device", domain: "light" })).toBe(
      "i-mdi-lightbulb-outline",
    );
    expect(deviceIcon({ kind: "device", domain: null })).toBe("i-mdi-devices");
  });

  it("never takes a name every object has for an icon", () => {
    // A device class is any text an integration gives.
    for (const name of ["constructor", "__proto__", "toString"]) {
      expect(
        deviceIcon({ kind: "device", domain: "sensor", device_class: name }),
      ).toEqual(deviceIcon({ kind: "device", domain: "sensor" }));
      expect(deviceIcon({ kind: "device", domain: name })).toBe(
        "i-mdi-devices",
      );
    }
  });

  it("pictures a sensor by what it senses", () => {
    expect(
      deviceIcon({
        kind: "device",
        domain: "binary_sensor",
        device_class: "motion",
      }),
    ).toBe("i-mdi-motion-sensor");
    expect(
      typeof deviceIcon({
        kind: "device",
        domain: "binary_sensor",
        device_class: "door",
      }),
    ).not.toBe("string");
    expect(
      deviceIcon({
        kind: "device",
        domain: "sensor",
        device_class: "temperature",
      }),
    ).toBe("i-mdi-thermometer");
    // A class of another domain, or none, says nothing: the domain does.
    expect(
      deviceIcon({ kind: "device", domain: "light", device_class: "motion" }),
    ).toBe("i-mdi-lightbulb-outline");
    expect(
      deviceIcon({
        kind: "device",
        domain: "binary_sensor",
        device_class: null,
      }),
    ).toBe("i-mdi-checkbox-blank-circle-outline");
  });
});
