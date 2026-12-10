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
 * Every custom property the code editor reads a colour from. A theme can set
 * any of them; the ones it leaves out come from Home Assistant's default
 * theme below, or from the page.
 */
const EDITOR_VARIABLES = new Set([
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
]);

/**
 * What Home Assistant's default theme gives the code editor, light and
 * dark: what differs between the two. The primary, accent and state colours
 * are the same in both, and the user picks the primary and accent in their
 * profile, so those stay the page's.
 *
 * From the frontend's `src/resources/theme/color/`: `color.globals.ts`
 * (`colorStyles` and `darkColorStyles`), with the light text colours
 * resolved through `semantic.globals.ts` and `core.globals.ts`. The light
 * theme sets no `--codemirror-*`: those are the fallbacks written in
 * `src/resources/codemirror.ts`. Neither sets the editor's background or
 * gutter: the editor falls back to the card and secondary background.
 */
const DEFAULT_THEME_STYLES: Record<CodeEditorMode, EditorStyles> = {
  light: {
    "code-editor-background-color": "var(--card-background-color)",
    "code-editor-gutter-color": "var(--secondary-background-color)",
    "card-background-color": "#ffffff",
    "primary-background-color": "#fafafa",
    "secondary-background-color": "#e5e5e5",
    // `--ha-color-text-primary`, `--ha-color-neutral-05`.
    "primary-text-color": "#141414",
    // `--ha-color-text-secondary`, `--ha-color-neutral-40`.
    "secondary-text-color": "#5e5e5e",
    "rgb-secondary-text-color": "114, 114, 114",
    "divider-color": "rgba(0, 0, 0, 0.12)",
    "scrollbar-thumb-color": "rgb(194, 194, 194)",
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
  },
  dark: {
    "code-editor-background-color": "var(--card-background-color)",
    "code-editor-gutter-color": "var(--secondary-background-color)",
    "card-background-color": "#1c1c1c",
    "primary-background-color": "#111111",
    "secondary-background-color": "#282828",
    "primary-text-color": "#e1e1e1",
    "secondary-text-color": "#9b9b9b",
    // Not in the theme: Home Assistant makes it of `--secondary-text-color`.
    "rgb-secondary-text-color": "155, 155, 155",
    "divider-color": "rgba(225, 225, 225, 0.12)",
    "scrollbar-thumb-color": "rgb(110, 110, 110)",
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
    // The dark theme sets `--codemirror-string-2`, which the editor does not
    // read: it shows its fallback.
    "codemirror-string2": "#07a",
    "codemirror-variable": "#f07178",
    "codemirror-variable-2": "#eeffff",
  },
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
  const base = DEFAULT_THEME_STYLES[dark ? "dark" : "light"];
  if (!theme) {
    return base;
  }

  // Like Home Assistant does on the page: the theme on top of its default,
  // the look of the mode on top of the theme.
  const variables = themeVariables(theme, dark);
  const styles: Record<string, string> = { ...base };
  for (const [variable, value] of Object.entries(variables)) {
    if (EDITOR_VARIABLES.has(variable)) {
      styles[variable] = value;
    }
  }

  addRgbVariants(styles, variables);
  addReferencedVariables(styles, variables);
  return styles;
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
 * The `rgb-` twins of hex colours, which Home Assistant makes for a theme
 * that has none of its own. The editor mixes those into its selections.
 */
function addRgbVariants(
  styles: Record<string, string>,
  variables: Record<string, string>,
): void {
  for (const name of EDITOR_VARIABLES) {
    if (!name.startsWith("rgb-") || name in variables) {
      continue;
    }

    const rgb = hexToRgb(variables[name.slice("rgb-".length)]);
    if (rgb) {
      styles[name] = rgb;
    }
  }
}

/**
 * A theme's own variables that the editor's ones lean on, like
 * `primary-text-color: var(--my-text)`: the page does not have them when it
 * shows another theme. Followed as deep as they go.
 */
function addReferencedVariables(
  styles: Record<string, string>,
  variables: Record<string, string>,
): void {
  const waiting = Object.values(styles);
  while (waiting.length) {
    const value = waiting.pop()!;
    for (const [, name] of value.matchAll(/var\(\s*--([\w-]+)/g)) {
      if (!(name in styles) && name in variables) {
        styles[name] = variables[name];
        waiting.push(variables[name]);
      }
    }
  }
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
