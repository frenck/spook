/** Dark or light, the way Home Assistant shows it. */
import type { HomeAssistant } from "@spook/shared/hass";
import { afterEach, describe, expect, it } from "vitest";
import { nextTick, shallowRef } from "vue";
import { followTheme } from "../src/theme";

const hassWith = (themes: Record<string, unknown>) =>
  ({ themes }) as unknown as HomeAssistant;

const root = document.documentElement;

afterEach(() => {
  root.classList.remove("dark");
  root.style.colorScheme = "";
});

describe("followTheme", () => {
  it("follows Home Assistant into dark and back", async () => {
    const hass = shallowRef(hassWith({ darkMode: true }));
    const stop = followTheme(hass);

    expect(root.classList.contains("dark")).toBe(true);
    expect(root.style.colorScheme).toBe("dark");

    hass.value = hassWith({ darkMode: false });
    await nextTick();
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.style.colorScheme).toBe("light");
    stop();
  });

  // Right after loading, Home Assistant can hand the panel its themes
  // before it worked out dark or light. Every update until then must keep
  // the panel light, not flip it each time.
  it("stays light while Home Assistant has not said dark yet", async () => {
    const hass = shallowRef(hassWith({ default_theme: "default" }));
    const stop = followTheme(hass);

    expect(root.classList.contains("dark")).toBe(false);
    hass.value = hassWith({ default_theme: "default" });
    await nextTick();
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.style.colorScheme).toBe("light");
    stop();
  });
});
