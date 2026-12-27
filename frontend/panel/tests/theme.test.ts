/** Dark or light, the way Home Assistant shows it. */
import type { HomeAssistant } from "@spook/shared/hass";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick, shallowRef } from "vue";
import { followTheme, withShownMode } from "../src/theme";

const hassWith = (themes: Record<string, unknown>) =>
  ({ themes }) as unknown as HomeAssistant;

const root = document.documentElement;

afterEach(() => {
  vi.restoreAllMocks();
  root.classList.remove("dark");
  root.style.colorScheme = "";
  root.style.backgroundColor = "";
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

describe("withShownMode", () => {
  /** What the panel takes Home Assistant for, with this theme and background. */
  const isDark = (
    theme: Record<string, unknown>,
    background: string,
    darkMode = false,
  ) => {
    vi.spyOn(window, "getComputedStyle").mockReturnValue({
      backgroundColor: background,
    } as CSSStyleDeclaration);
    return withShownMode(
      hassWith({ darkMode, theme: "mine", themes: { mine: theme } }),
    ).themes.darkMode;
  };

  it.each([
    "rgb(17, 17, 17)",
    "rgba(0, 31, 31, 0.7)",
    "color(srgb 0.1 0.1 0.12)",
    "color(display-p3 0 0 0)",
    "color(display-p3 0.1 0.1 0.1 / 0.7)",
    "oklch(0.2 0.01 none)",
    "lab(10 0 -5)",
  ])("takes a theme without modes for dark on %s", (background) => {
    expect(isDark({}, background)).toBe(true);
  });

  it.each([
    "rgb(250, 250, 250)",
    "color(display-p3 0.98 0.98 0.98)",
    "oklch(0.97 0.01 250)",
    "lab(97 0 0)",
    // Hardly there: what is behind it shows.
    "rgba(0, 0, 0, 0.1)",
  ])("takes a theme without modes for light on %s", (background) => {
    expect(isDark({}, background)).toBe(false);
  });

  it.each(["transparent", "rgba(0, 0, 0, 0)", "oklch(0.2 0.01 250 / 0)", ""])(
    "stays light when the background says neither: '%s'",
    (background) => {
      expect(isDark({}, background)).toBe(false);
    },
  );

  it("leaves it to a theme that has modes", () => {
    expect(isDark({ modes: { light: {} } }, "rgb(17, 17, 17)")).toBe(false);
    expect(isDark({ modes: { dark: {} } }, "rgb(250, 250, 250)", true)).toBe(
      true,
    );
  });

  it("leaves Home Assistant's own theme, and themes not there yet, alone", () => {
    root.style.backgroundColor = "rgb(17, 17, 17)";
    const own = hassWith({ darkMode: false, theme: "default", themes: {} });
    const none = {} as HomeAssistant;

    expect(withShownMode(own)).toBe(own);
    expect(withShownMode(none)).toBe(none);
  });
});
