import { describe, expect, it } from "vitest";
import { applyEditorStyles, editorThemeStyles } from "../src/code-editor/theme";

/* Home Assistant's themes, as `hass.themes` holds them. */
const themes = (overrides: Record<string, unknown> = {}) => ({
  darkMode: false,
  theme: "default",
  themes: {
    // Both looks.
    nord: {
      "primary-color": "#88c0d0",
      modes: {
        light: { "card-background-color": "#eceff4" },
        dark: {
          "card-background-color": "#2e3440",
          "primary-text-color": "var(--nord-snow)",
          "nord-snow": "var(--nord-white)",
          "nord-white": "#eceff4",
          "unrelated-color": "#123456",
        },
      },
    },
    // One look, without modes.
    midnight: {
      "card-background-color": "#000033",
      "secondary-text-color": "#abc",
      "codemirror-keyword": "#ff00ff",
    },
    // Only dark.
    "dark only": { modes: { dark: { "card-background-color": "#101010" } } },
    // Only one of Home Assistant's semantic colours, under the alias.
    semantic: { "ha-color-text-primary": "#ff00ff" },
    // A colour made of the `rgb-` twin of another, which Home Assistant
    // makes for every hex colour.
    twins: {
      "primary-text-color": "#ffffff",
      "codemirror-string": "rgb(var(--rgb-primary-text-color))",
    },
    // Dark, pointing the text back at Home Assistant's semantic token.
    "dark alias": {
      modes: {
        light: {},
        dark: { "primary-text-color": "var(--ha-color-text-primary)" },
      },
    },
  },
  ...overrides,
});

/**
 * What a variable comes to on the editor: its `var()` filled in from what
 * is set there, the way the browser resolves it on that element.
 */
const resolved = (styles: Record<string, string>, name: string): string =>
  styles[name].replace(/var\(--([\w-]+)\)/g, (reference, inner: string) =>
    inner in styles ? resolved(styles, inner) : reference,
  );

describe("the colours of the code editor", () => {
  it("leaves the editor to the page while nothing is picked", () => {
    expect(editorThemeStyles(themes(), undefined, undefined)).toBeUndefined();
  });

  it("gives Home Assistant's default dark on a light page", () => {
    const styles = editorThemeStyles(themes(), undefined, "dark")!;

    expect(styles["card-background-color"]).toBe("#1c1c1c");
    expect(styles["codemirror-keyword"]).toBe("#c792ea");
    expect(styles["code-editor-background-color"]).toBe(
      "var(--card-background-color)",
    );
    // The primary colour is the user's, in both looks.
    expect(styles["primary-color"]).toBeUndefined();
  });

  it("gives Home Assistant's default light on a dark page, the fallbacks of CodeMirror too", () => {
    const styles = editorThemeStyles(
      themes({ darkMode: true }),
      "default",
      "light",
    )!;

    expect(styles["card-background-color"]).toBe("#ffffff");
    expect(resolved(styles, "primary-text-color")).toBe("#141414");
    expect(resolved(styles, "secondary-text-color")).toBe("#5e5e5e");
    expect(styles["codemirror-keyword"]).toBe("#6262FF");
    // Home Assistant's stylesheet has its own, and a light default makes no
    // twins: nothing is laid over the stylesheet.
    expect(styles["rgb-secondary-text-color"]).toBe("114, 114, 114");
  });

  it("takes the look of a theme with both by the mode, or by the page", () => {
    expect(
      editorThemeStyles(themes(), "nord", "dark")!["card-background-color"],
    ).toBe("#2e3440");
    expect(
      editorThemeStyles(themes(), "nord", undefined)!["card-background-color"],
    ).toBe("#eceff4");
    expect(
      editorThemeStyles(themes({ darkMode: true }), "nord", undefined)![
        "card-background-color"
      ],
    ).toBe("#2e3440");
  });

  it("puts the theme on top of the default, with the rgb twin of its colours", () => {
    const styles = editorThemeStyles(themes(), "midnight", undefined)!;

    expect(styles["card-background-color"]).toBe("#000033");
    expect(styles["codemirror-keyword"]).toBe("#ff00ff");
    expect(styles["rgb-secondary-text-color"]).toBe("170, 187, 204");
    // What the theme leaves out comes from the default.
    expect(styles["divider-color"]).toBe("rgba(0, 0, 0, 0.12)");
  });

  it("keeps the one look of a theme, whatever the mode", () => {
    expect(
      resolved(
        editorThemeStyles(themes(), "midnight", "dark")!,
        "primary-text-color",
      ),
    ).toBe("#141414");
    expect(
      editorThemeStyles(themes(), "dark only", "light")![
        "card-background-color"
      ],
    ).toBe("#101010");
  });

  it("brings along the theme's own variables its colours lean on, and no others", () => {
    const styles = editorThemeStyles(themes(), "nord", "dark")!;

    expect(styles["primary-text-color"]).toBe("var(--nord-snow)");
    expect(styles["nord-snow"]).toBe("var(--nord-white)");
    expect(styles["nord-white"]).toBe("#eceff4");
    expect(styles["unrelated-color"]).toBeUndefined();
    expect(styles["rgb-unrelated-color"]).toBeUndefined();
  });

  it("goes by the page's theme with a mode, when the editor has none of its own", () => {
    const styles = editorThemeStyles(
      themes({ theme: "nord" }),
      undefined,
      "dark",
    )!;

    expect(styles["card-background-color"]).toBe("#2e3440");
  });

  it("follows the page again once the picked theme is gone", () => {
    expect(editorThemeStyles(themes(), "gone", undefined)).toBeUndefined();
    expect(
      editorThemeStyles(themes(), "gone", "dark")!["card-background-color"],
    ).toBe("#1c1c1c");
  });

  it("keeps Home Assistant's aliases, so a theme that sets only a semantic colour colours the text", () => {
    const styles = editorThemeStyles(themes(), "semantic", undefined)!;

    expect(styles["primary-text-color"]).toBe("var(--ha-color-text-primary)");
    expect(resolved(styles, "primary-text-color")).toBe("#ff00ff");
  });

  it("gives a semantic token its dark value in dark, like Home Assistant: white, not light's text", () => {
    const styles = editorThemeStyles(themes(), "dark alias", "dark")!;

    expect(resolved(styles, "primary-text-color")).toBe("#ffffff");
    expect(resolved(styles, "card-background-color")).toBe("#1c1c1c");
  });

  it("makes the dark twin of the secondary text, like Home Assistant does", () => {
    const styles = editorThemeStyles(themes(), undefined, "dark")!;

    expect(styles["rgb-secondary-text-color"]).toBe("155, 155, 155");
  });

  it("makes an rgb twin for every hex colour, and brings the ones the editor leans on", () => {
    const styles = editorThemeStyles(themes(), "twins", undefined)!;

    expect(styles["rgb-primary-text-color"]).toBe("255, 255, 255");
    expect(resolved(styles, "codemirror-string")).toBe("rgb(255, 255, 255)");
  });

  it("answers the same question with the same object", () => {
    const page = themes();

    expect(editorThemeStyles(page, "nord", "dark")).toBe(
      editorThemeStyles(page, "nord", "dark"),
    );
  });
});

describe("colouring an editor", () => {
  it("sets the variables on the editor, and takes off what it set", () => {
    const editor = document.createElement("ha-code-editor");
    editor.style.setProperty("--somebody-elses", "red");

    applyEditorStyles(editor, { "card-background-color": "#000", a: "1" });
    expect(editor.style.getPropertyValue("--card-background-color")).toBe(
      "#000",
    );

    applyEditorStyles(editor, { "card-background-color": "#fff" });
    expect(editor.style.getPropertyValue("--card-background-color")).toBe(
      "#fff",
    );
    expect(editor.style.getPropertyValue("--a")).toBe("");

    applyEditorStyles(editor, undefined);
    expect(editor.style.getPropertyValue("--card-background-color")).toBe("");
    expect(editor.style.getPropertyValue("--somebody-elses")).toBe("red");
  });
});
