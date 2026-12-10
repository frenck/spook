/**
 * The colours of the code editor, when the user picked another theme for
 * it, or light or dark, on Spook's Settings page.
 *
 * Home Assistant colours its code editor with CSS custom properties, read
 * inside the shadow root of `ha-code-editor`: by the CodeMirror theme and
 * highlight style in `src/resources/codemirror.ts` of its frontend, and by
 * the styles of `src/components/ha-code-editor.ts`. Set on the editor
 * element, they win over what it inherits from the page, for that editor
 * alone. The rest of the page stays as it is.
 */
import type { HomeAssistant, ThemeDefinition } from "@spook/shared/hass";
import { type CodeEditorMode, DEFAULT_THEME } from "@spook/shared/user-data";

/** Custom properties without their `--`, to their values. */
export type EditorStyles = Readonly<Record<string, string>>;

/**
 * Every custom property the code editor reads a colour from. What Spook
 * sets on the editor starts from these, and takes along what their values
 * lean on: an alias like `primary-text-color: var(--ha-color-text-primary)`
 * brings `ha-color-text-primary`, so a theme that sets only that one still
 * colours the editor's text.
 */
const EDITOR_VARIABLES = [
  "code-editor-background-color",
  "code-editor-gutter-color",
  "card-background-color",
  "primary-background-color",
  "secondary-background-color",
  "primary-text-color",
  "secondary-text-color",
  "rgb-secondary-text-color",
  "text-primary-color",
  "divider-color",
  "scrollbar-thumb-color",
  "primary-color",
  "rgb-primary-color",
  "accent-color",
  "rgb-accent-color",
  "error-color",
  "warning-color",
  "info-color",
  "codemirror-atom",
  "codemirror-comment",
  "codemirror-def",
  "codemirror-keyword",
  "codemirror-meta",
  "codemirror-number",
  "codemirror-operator",
  "codemirror-property",
  "codemirror-qualifier",
  "codemirror-string",
  "codemirror-string2",
  "codemirror-variable",
  "codemirror-variable-2",
];

/**
 * Home Assistant's default theme, as its stylesheet has it on every page,
 * light: only what the editor's variables reach, aliases kept as aliases.
 * Reached through the light or the dark value: dark points
 * `ha-color-text-primary` at `white-color`, so that one is here too.
 * From the frontend's `src/resources/theme/color/`: `core.globals.ts`
 * (`coreColorStyles`), `semantic.globals.ts` (`semanticColorStyles`) and
 * `color.globals.ts` (`colorStyles`).
 *
 * Not the primary and accent colours: the user picks those in their
 * profile, and Home Assistant lays them over the default theme. Those stay
 * the page's, unless the picked theme sets them.
 */
const DEFAULT_LIGHT: EditorStyles = {
  "card-background-color": "#ffffff",
  "divider-color": "rgba(0, 0, 0, 0.12)",
  "error-color": "#db4437",
  "ha-color-neutral-05": "#141414",
  "ha-color-neutral-40": "#5e5e5e",
  "ha-color-neutral-80": "#cccccc",
  "ha-color-text-primary": "var(--ha-color-neutral-05)",
  "ha-color-text-secondary": "var(--ha-color-neutral-40)",
  "info-color": "#039be5",
  "primary-background-color": "#fafafa",
  "primary-text-color": "var(--ha-color-text-primary)",
  "rgb-secondary-text-color": "114, 114, 114",
  "scrollbar-thumb-color": "rgb(194, 194, 194)",
  "secondary-background-color": "#e5e5e5",
  "secondary-text-color": "var(--ha-color-text-secondary)",
  "warning-color": "#ffa600",
  "white-color": "#ffffff",
};

/**
 * What Home Assistant lays over its stylesheet for dark: its
 * `darkColorVariables` (`color/index.ts`, made of `darkColorStyles` and
 * `darkSemanticColorStyles`), as far as the editor's variables reach.
 * That counts the aliases of light too: a dark theme with
 * `primary-text-color: var(--ha-color-text-primary)` is white in Home
 * Assistant, and would be light's `#141414` without the dark token here.
 */
const DEFAULT_DARK: EditorStyles = {
  "card-background-color": "#1c1c1c",
  "codemirror-atom": "#f78c6c",
  "codemirror-comment": "#545454",
  "codemirror-def": "#82aaff",
  "codemirror-keyword": "#c792ea",
  "codemirror-meta": "#ffcb6b",
  "codemirror-number": "#ff5370",
  "codemirror-operator": "#89ddff",
  "codemirror-property": "#c792ea",
  "codemirror-qualifier": "#decb6b",
  "codemirror-string": "#c3e88d",
  "codemirror-variable": "#f07178",
  "codemirror-variable-2": "#eeffff",
  "divider-color": "rgba(225, 225, 225, 0.12)",
  "ha-color-text-primary": "var(--white-color)",
  "ha-color-text-secondary": "var(--ha-color-neutral-80)",
  "primary-background-color": "#111111",
  "primary-text-color": "#e1e1e1",
  "scrollbar-thumb-color": "rgb(110, 110, 110)",
  "secondary-background-color": "#282828",
  "secondary-text-color": "#9b9b9b",
};

/**
 * What the editor falls back to where Home Assistant's theme sets nothing:
 * the second argument of each `var()` in `src/resources/codemirror.ts`.
 * Set too, so a page in the other mode, or with another theme, does not
 * show through. The dark theme sets `--codemirror-string-2`, which the
 * editor does not read: dark shows the fallback of `string2` as well.
 */
const EDITOR_FALLBACKS: EditorStyles = {
  "code-editor-background-color": "var(--card-background-color)",
  "code-editor-gutter-color": "var(--secondary-background-color)",
  "codemirror-atom": "#F90",
  "codemirror-comment": "#777",
  "codemirror-def": "#8DA6CE",
  "codemirror-keyword": "#6262FF",
  "codemirror-meta": "var(--primary-text-color)",
  "codemirror-number": "#ca7841",
  "codemirror-operator": "#cda869",
  "codemirror-property": "#905",
  "codemirror-qualifier": "#690",
  "codemirror-string": "#07a",
  "codemirror-string2": "#07a",
  "codemirror-variable": "#07a",
  "codemirror-variable-2": "#690",
};

type Themes = HomeAssistant["themes"];

// The last answer, and what it was asked with. Every update of every editor
// asks, and the answer only changes with the settings or the themes: Home
// Assistant hands over a new `themes` object when one of those changes.
let last:
  | {
      themes: Themes;
      themeName: string | undefined;
      mode: CodeEditorMode | undefined;
      styles: EditorStyles | undefined;
    }
  | undefined;

/**
 * The custom properties for the code editor, or undefined when it looks
 * like the page: no theme and no mode of its own, or a theme that is no
 * longer installed and no mode. The same object for the same question.
 */
export function editorThemeStyles(
  themes: Themes,
  themeName: string | undefined,
  mode: CodeEditorMode | undefined,
): EditorStyles | undefined {
  if (
    !last ||
    last.themes !== themes ||
    last.themeName !== themeName ||
    last.mode !== mode
  ) {
    last = {
      themes,
      themeName,
      mode,
      styles: findEditorStyles(themes, themeName, mode),
    };
  }
  return last.styles;
}

function findEditorStyles(
  themes: Themes,
  themeName: string | undefined,
  mode: CodeEditorMode | undefined,
): EditorStyles | undefined {
  // A theme that went: the editor goes by the page's theme again.
  const chosen =
    themeName === DEFAULT_THEME || installedTheme(themes, themeName)
      ? themeName
      : undefined;
  if (chosen === undefined && mode === undefined) {
    return undefined;
  }

  const name = chosen ?? themes.theme ?? DEFAULT_THEME;
  const theme = installedTheme(themes, name);
  const dark = isDark(theme, mode ?? (themes.darkMode ? "dark" : "light"));

  // The way `applyThemesOnElement` in the frontend's
  // `src/common/dom/apply_themes_on_element.ts` builds what it sets: the
  // dark defaults for dark, the theme's look on top, and an `rgb-` twin for
  // every hex colour among those that has none of its own. Here on top of
  // what the stylesheet gives every page, and what the editor falls back to.
  const rules = {
    ...(dark ? DEFAULT_DARK : {}),
    ...(theme ? themeVariables(theme, dark) : {}),
  };
  const available = {
    ...EDITOR_FALLBACKS,
    ...DEFAULT_LIGHT,
    ...rules,
    ...rgbTwins(rules),
  };

  return reachable(available);
}

function installedTheme(
  themes: Themes,
  name: string | undefined,
): ThemeDefinition | undefined {
  if (name === undefined || name === DEFAULT_THEME) {
    return undefined;
  }

  const theme = themes.themes?.[name];
  return typeof theme === "object" && theme !== null ? theme : undefined;
}

/**
 * Whether the editor gets the dark look. Only a theme with both looks, or
 * Home Assistant's own, follows the mode. One with a single look keeps it,
 * and one without modes is one look on the light base: the way Home
 * Assistant's theme picker treats them.
 */
function isDark(
  theme: ThemeDefinition | undefined,
  mode: CodeEditorMode,
): boolean {
  const modes = theme && isObject(theme.modes) ? theme.modes : undefined;
  const light = modes !== undefined && "light" in modes;
  const dark = modes !== undefined && "dark" in modes;

  if (theme === undefined || (light && dark)) {
    return mode === "dark";
  }
  return dark;
}

/** The variables of a theme for one look, as text. */
function themeVariables(
  theme: ThemeDefinition,
  dark: boolean,
): Record<string, string> {
  const { modes, ...base } = theme;
  const look = isObject(modes) ? modes[dark ? "dark" : "light"] : undefined;

  const variables: Record<string, string> = {};
  for (const [name, value] of Object.entries({
    ...base,
    ...(isObject(look) ? look : {}),
  })) {
    if (typeof value === "string" || typeof value === "number") {
      variables[name] = String(value);
    }
  }
  return variables;
}

/**
 * The `rgb-` twins of hex colours, like `processTheme` in the frontend's
 * `src/common/dom/apply_themes_on_element.ts` makes them: for every one,
 * unless the colours already have that twin.
 */
function rgbTwins(variables: Record<string, string>): Record<string, string> {
  const twins: Record<string, string> = {};
  for (const [name, value] of Object.entries(variables)) {
    const rgb = hexToRgb(value);
    if (rgb && !(`rgb-${name}` in variables)) {
      twins[`rgb-${name}`] = rgb;
    }
  }
  return twins;
}

/**
 * The editor's variables, and everything their values lean on, as deep as
 * it goes: an alias set on the editor resolves on the editor, so what it
 * points at has to be there too. The rest stays off the editor.
 */
function reachable(available: Record<string, string>): EditorStyles {
  const styles: Record<string, string> = {};
  const waiting = EDITOR_VARIABLES.filter((name) => name in available);
  while (waiting.length) {
    const name = waiting.pop()!;
    if (name in styles) {
      continue;
    }

    styles[name] = available[name];
    for (const [, referenced] of available[name].matchAll(
      /var\(\s*--([\w-]+)/g,
    )) {
      if (referenced in available) {
        waiting.push(referenced);
      }
    }
  }
  return styles;
}

function hexToRgb(value: string | undefined): string | undefined {
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value?.trim() ?? "")?.[1];
  if (!hex) {
    return undefined;
  }

  const full =
    hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex;
  return [0, 2, 4]
    .map((start) => parseInt(full.slice(start, start + 2), 16))
    .join(", ");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// What Spook set on each editor, to take off again.
const applied = new WeakMap<HTMLElement, EditorStyles>();

/**
 * Sets the styles on the editor, and takes off what Spook set before and
 * no longer sets. Undefined takes all of it off: the page's colours again.
 */
export function applyEditorStyles(
  editor: HTMLElement,
  styles: EditorStyles | undefined,
): void {
  const before = applied.get(editor);
  if (before === styles) {
    return;
  }

  for (const name of Object.keys(before ?? {})) {
    if (!styles || !(name in styles)) {
      editor.style.removeProperty(`--${name}`);
    }
  }
  for (const [name, value] of Object.entries(styles ?? {})) {
    editor.style.setProperty(`--${name}`, value);
  }

  if (styles) {
    applied.set(editor, styles);
  } else {
    applied.delete(editor);
  }
}
