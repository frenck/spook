/**
 * A small preview before an icon or a colour in YAML: the icon of
 * `icon: mdi:lightbulb`, a swatch before `color: "#ff9800"` or
 * `rgb_color: [255, 152, 0]`.
 *
 * A wrong preview is worse than none, a missing one is fine. So Spook
 * previews only what it can read for certain:
 *
 * - An icon of a set Home Assistant draws: `mdi:` and the prefixes it
 *   keeps for it, and every set registered on the page, like `spook:` and
 *   `my:`. Drawn by Home Assistant's own `ha-icon`, and shown only once it
 *   drew something: a name a set does not have shows nothing at all.
 * - A colour as `#rrggbb` or `#rgb`, quoted, as the value of a key that
 *   takes a colour. Unquoted, YAML reads the `#` as the start of a comment.
 * - `rgb_color` as a list of three whole numbers from 0 to 255, on one
 *   line or one item a line.
 * - A colour by its name: the names Home Assistant's lights know, as the
 *   value of `color_name`, and the colours of the theme and of CSS, as
 *   the value of `color`, the way a dashboard draws them.
 *
 * Nothing in a template, nothing in a comment, a key or a block of text:
 * the walk over the values (`yamlValues` of `navigate.ts`) leaves those
 * out already.
 *
 * Icons and colours each have a switch of their own: the picker goes with
 * the colours.
 *
 * A swatch of a colour of the theme, of a quoted `#hex` and of an
 * `rgb_color` is a button: it opens Home Assistant's own colour picker
 * (`color-picker.ts`), and writes the pick back the way the colour was
 * written. A colour by its name of CSS or of `color_name` gets no button:
 * there is no picker of names, and no guessing the nearest one.
 *
 * Its own layer, apart from the inlay hints: those are drawn anew when a
 * name in Home Assistant changes, these only when the text does. Drawn a
 * moment after the text changes, and only when they differ from what is
 * drawn.
 */
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import {
  type OpenColorPicker,
  openColorPicker,
  type PickedColor,
  pickerAvailable,
  type PickerKind,
  type RgbColor,
  whenPickersDefined,
} from "./color-picker";
import { type DecorationKit, installDecorationLayer } from "./decorations";
import { yamlValues } from "./navigate";

/* eslint-disable @typescript-eslint/no-explicit-any -- CodeMirror is Home
   Assistant's copy, and its types are not ours to import. */

const REDRAW_DELAY_IN_MS = 300;

// How long a failed load of Spook's strings waits before it is tried again.
const LABEL_RETRY_IN_MS = 10_000;

// A huge dashboard stays cheap: the previews of the first values only.
export const MAX_PREVIEWS = 500;

const ICON_CLASS = "spook-preview-icon";
const COLOR_CLASS = "spook-preview-color";
const COLOR_BUTTON_CLASS = "spook-preview-color-button";

// What `ha-icon` draws as Material Design Icons. Every other prefix is a
// set registered in `window.customIcons`, or the older `customIconsets`.
const MDI_PREFIXES = ["mdi", "hass", "hassio", "hademo"];

const ICON = /^([a-z0-9_-]+):([a-z0-9_-]+)$/;

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

// A whole number from 0 to 255, without a leading zero: YAML 1.1, which
// Home Assistant reads, takes `010` for eight.
const BYTE = /^(?:0|[1-9][0-9]{0,2})$/;

// Keys that end in `_color` but hold no colour as text: a list of numbers,
// or whether to colour at all.
const NOT_HEX_KEYS = new Set([
  "rgb_color",
  "rgbw_color",
  "rgbww_color",
  "hs_color",
  "xy_color",
  "state_color",
]);

// The colours of Home Assistant's theme, which a dashboard draws as
// `var(--<name>-color)` (`computeCssColor` of the frontend). Checked
// against the frontend by the canary.
export const THEME_COLORS = new Set([
  "primary",
  "accent",
  "red",
  "pink",
  "purple",
  "deep-purple",
  "indigo",
  "blue",
  "light-blue",
  "cyan",
  "teal",
  "green",
  "light-green",
  "lime",
  "yellow",
  "amber",
  "orange",
  "deep-orange",
  "brown",
  "light-grey",
  "grey",
  "dark-grey",
  "blue-grey",
  "black",
  "white",
  "primary-text",
  "secondary-text",
  "disabled",
]);

// The colours a light takes by `color_name`: `COLORS` of core's
// `homeassistant/util/color.py`, the colours of CSS 3. Checked against
// core by the canary. Every one is a colour of CSS by the same name, and
// the same colour, but the two core adds.
export const LIGHT_COLOR_NAMES = new Set(
  (
    "aliceblue antiquewhite aqua aquamarine azure beige bisque black " +
    "blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse " +
    "chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan " +
    "darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta " +
    "darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen " +
    "darkslateblue darkslategray darkslategrey darkturquoise darkviolet " +
    "deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite " +
    "forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green " +
    "greenyellow grey honeydew hotpink indianred indigo ivory khaki " +
    "lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral " +
    "lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey " +
    "lightpink lightsalmon lightseagreen lightskyblue lightslategray " +
    "lightslategrey lightsteelblue lightyellow lime limegreen linen " +
    "magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple " +
    "mediumseagreen mediumslateblue mediumspringgreen mediumturquoise " +
    "mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite " +
    "navy navyblue oldlace olive olivedrab orange orangered orchid " +
    "palegoldenrod palegreen paleturquoise palevioletred papayawhip " +
    "peachpuff peru pink plum powderblue purple red rosybrown royalblue " +
    "saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue " +
    "slateblue slategray slategrey snow springgreen steelblue tan teal " +
    "thistle tomato turquoise violet wheat white whitesmoke yellow " +
    "yellowgreen homeassistant"
  ).split(" "),
);

// The two of core's own, as the colour CSS draws.
const CORE_ONLY_COLORS: Record<string, string> = {
  navyblue: "navy",
  homeassistant: "#18bcf2",
};

/**
 * How a colour is written, when a picker can write it back: a colour of
 * the theme by its name, a quoted `#hex`, or a list of `rgb_color`.
 */
export type ColorWriting = "theme" | "hex" | "rgb";

/** A preview: what it shows, before the value it shows it for. */
export type Preview =
  | { kind: "icon"; at: number; icon: string }
  | {
      kind: "color";
      at: number;
      /** The colour, as CSS draws it. */
      color: string;
      /** Where the colour is written, the list of `rgb_color` whole. */
      from: number;
      to: number;
      /** How it is written. None for a name of CSS or of `color_name`. */
      writing?: ColorWriting;
      /** Where each number of an `rgb_color` is written. */
      numbers?: { from: number; to: number }[];
    };

type ColorPreview = Extract<Preview, { kind: "color" }>;

export type PreviewKind = Preview["kind"];

export const ALL_PREVIEW_KINDS: ReadonlySet<PreviewKind> = new Set([
  "icon",
  "color",
]);

export interface PreviewsOptions {
  /**
   * The kinds of previews the user has switched on. None while Spook is
   * switched off in the code editor.
   */
  kinds: () => ReadonlySet<PreviewKind>;
  hass: () => HomeAssistant | undefined;
  strings: () => Promise<LocalizeFunc>;
  stringKey: (key: string) => string;
}

interface CodeEditorElement extends HTMLElement {
  mode?: string;
  readOnly?: boolean;
}

// The picker of each way a colour is written.
const PICKERS: Record<ColorWriting, PickerKind> = {
  theme: "theme",
  hex: "rgb",
  rgb: "rgb",
};

interface Value {
  key: string;
  named: { value: string; from: number; to: number };
  line: {
    start: number;
    key?: string;
    dash: number;
    valueFrom: number;
    valueTo: number;
  };
}

/** The prefixes of the icon sets Home Assistant can draw on this page. */
export function knownIconSets(): Set<string> {
  const page = window as {
    customIcons?: Record<string, unknown>;
    customIconsets?: Record<string, unknown>;
  };
  return new Set([
    ...MDI_PREFIXES,
    ...Object.keys(page.customIcons ?? {}),
    ...Object.keys(page.customIconsets ?? {}),
  ]);
}

/**
 * The previews for a YAML text, in the order it is written, at most
 * `limit`. Only of the `kinds` asked for.
 */
export function findPreviews(
  text: string,
  iconSets: ReadonlySet<string>,
  limit = MAX_PREVIEWS,
  kinds: ReadonlySet<PreviewKind> = ALL_PREVIEW_KINDS,
): Preview[] {
  const previews: Preview[] = [];
  const icons = kinds.has("icon");
  const colors = kinds.has("color");

  // The numbers of one `rgb_color`, gathered until the list ends.
  let rgb: Value[] = [];
  const endRgb = () => {
    const preview = rgbPreview(text, rgb);
    if (preview) {
      previews.push(preview);
    }
    rgb = [];
  };

  for (const value of yamlValues(text)) {
    // Before anything else: a long run of `rgb_color` lists ends the walk
    // here too.
    if (previews.length >= limit) {
      break;
    }

    if (value.key === "rgb_color" && colors) {
      const last = rgb[rgb.length - 1];
      if (last && !sameList(text, last, value)) {
        endRgb();
      }
      rgb.push(value);
      continue;
    }
    if (rgb.length) {
      endRgb();
      if (previews.length >= limit) {
        break;
      }
    }

    const preview =
      (icons ? iconPreview(text, value, iconSets) : undefined) ??
      (colors ? colorPreview(text, value) : undefined);
    if (preview) {
      previews.push(preview);
    }
  }
  if (rgb.length) {
    endRgb();
  }

  return previews.slice(0, limit);
}

/** Whether a value is written between quotes. */
function quoted(text: string, { from, to }: Value["named"]): boolean {
  const quote = text[from - 1];
  return (quote === "'" || quote === '"') && text[to] === quote;
}

/** Where a preview of a value goes: before it, and before its quote. */
function before(text: string, named: Value["named"]): number {
  return quoted(text, named) ? named.from - 1 : named.from;
}

function iconPreview(
  text: string,
  { named }: Value,
  iconSets: ReadonlySet<string>,
): Preview | undefined {
  const prefix = ICON.exec(named.value)?.[1];
  return prefix && iconSets.has(prefix)
    ? { kind: "icon", at: before(text, named), icon: named.value }
    : undefined;
}

function colorPreview(
  text: string,
  { key, named }: Value,
): Preview | undefined {
  const color = colorOf(text, key, named);
  if (!color) {
    return undefined;
  }

  const preview: ColorPreview = {
    kind: "color",
    at: before(text, named),
    color,
    from: named.from,
    to: named.to,
  };
  // A name of CSS or of `color_name` stays a plain swatch. A hex is a hex
  // as written, not as shown: `color_name: homeassistant` shows as one,
  // and a hex written there would be a comment to YAML.
  if (HEX_COLOR.test(named.value)) {
    preview.writing = "hex";
  } else if (color.startsWith("var(")) {
    preview.writing = "theme";
  }
  return preview;
}

/** The colour a value of a key is, as CSS draws it, when that is certain. */
function colorOf(
  text: string,
  key: string,
  named: Value["named"],
): string | undefined {
  const { value } = named;

  if (key === "color_name") {
    // Core takes the name without spaces, in any case.
    const name = value.replace(/ /g, "").toLowerCase();
    return LIGHT_COLOR_NAMES.has(name)
      ? (CORE_ONLY_COLORS[name] ?? name)
      : undefined;
  }

  const takesColor =
    key === "color" || (key.endsWith("_color") && !NOT_HEX_KEYS.has(key));
  if (!takesColor) {
    return undefined;
  }
  if (HEX_COLOR.test(value)) {
    return quoted(text, named) ? value : undefined;
  }
  if (key !== "color") {
    return undefined;
  }

  // The way a dashboard draws it: a colour of the theme first, as written,
  // then a colour of CSS, in any case.
  if (THEME_COLORS.has(value)) {
    return `var(--${value}-color)`;
  }
  const name = value.toLowerCase();
  const inCss =
    name === "rebeccapurple" ||
    (LIGHT_COLOR_NAMES.has(name) && !(name in CORE_ONLY_COLORS));
  return inCss ? name : undefined;
}

/** The text of the line a place is on, without its line break. */
function lineAt(text: string, start: number): string {
  const end = text.indexOf("\n", start);
  return text.slice(start, end < 0 ? text.length : end);
}

/** Where the line after the one that starts at `start` starts, or -1. */
function nextLineStart(text: string, start: number): number {
  const end = text.indexOf("\n", start);
  return end < 0 ? -1 : end + 1;
}

/**
 * Whether a number of `rgb_color` belongs to the same list as the one
 * before it: the next item of a flow list on the same line, or the item of
 * a block list on the very next line.
 */
function sameList(text: string, last: Value, next: Value): boolean {
  if (last.line.key !== undefined || next.line.key !== undefined) {
    return last.line === next.line;
  }
  return (
    nextLineStart(text, last.line.start) === next.line.start &&
    last.line.dash === next.line.dash
  );
}

/**
 * The swatch of an `rgb_color`, when its list is three whole numbers from
 * 0 to 255, and nothing else: no item the walk left out, like a template,
 * no fourth one further down.
 */
function rgbPreview(text: string, list: Value[]): Preview | undefined {
  if (
    list.length !== 3 ||
    !list.every(
      ({ named }) =>
        BYTE.test(named.value) &&
        Number(named.value) <= 255 &&
        !quoted(text, named),
    )
  ) {
    return undefined;
  }

  const [first, , last] = list;
  const color = `rgb(${list.map(({ named }) => named.value).join(", ")})`;

  // `rgb_color: [255, 152, 0]`: the walk gives every item of the list.
  if (first.line.key === "rgb_color") {
    return text[first.line.valueFrom] === "["
      ? {
          kind: "color",
          at: first.line.valueFrom,
          color,
          from: first.line.valueFrom,
          to: first.line.valueTo,
          writing: "rgb",
          numbers: rgbNumbers(list),
        }
      : undefined;
  }

  // One item a line. Each a plain number, not a list of its own.
  if (
    first.line.key !== undefined ||
    first.line.dash < 0 ||
    list.some(({ line }) => text[line.valueFrom] === "[")
  ) {
    return undefined;
  }

  // Right under its key: no item before the first that the walk left out.
  const holderStart = text.lastIndexOf("\n", first.line.start - 2) + 1;
  if (
    first.line.start === 0 ||
    !/^[ \t]*(?:-[ \t]+)*rgb_color[ \t]*:[ \t]*$/.test(
      lineAt(text, holderStart),
    )
  ) {
    return undefined;
  }

  // And nothing after the third that still belongs to the list.
  for (
    let start = nextLineStart(text, last.line.start);
    start >= 0;
    start = nextLineStart(text, start)
  ) {
    const line = lineAt(text, start);
    if (/^[ \t]*(?:#.*)?$/.test(line)) {
      continue;
    }
    const indent = /^ */.exec(line)![0].length;
    if (
      indent > last.line.dash ||
      (indent === last.line.dash && /^-(?:[ \t]|$)/.test(line.slice(indent)))
    ) {
      return undefined;
    }
    break;
  }

  return {
    kind: "color",
    at: first.named.from,
    color,
    from: first.named.from,
    to: last.named.to,
    writing: "rgb",
    numbers: rgbNumbers(list),
  };
}

const rgbNumbers = (list: Value[]) =>
  list.map(({ named }) => ({ from: named.from, to: named.to }));

/** The colour a swatch shows as red, green and blue, for the RGB selector. */
export function rgbOf(text: string, preview: ColorPreview): RgbColor {
  if (preview.writing === "rgb" && preview.numbers) {
    return preview.numbers.map(({ from, to }) =>
      Number(text.slice(from, to)),
    ) as RgbColor;
  }

  const hex = text.slice(preview.from + 1, preview.to);
  const full =
    hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex;
  return [0, 2, 4].map((at) =>
    parseInt(full.slice(at, at + 2), 16),
  ) as RgbColor;
}

/**
 * What replaces a colour, from `preview.from` to `preview.to`, written the
 * way it was. Undefined when the pick does not fit how it is written.
 *
 * - A colour of the theme: the name picked, when it is one of the theme.
 *   The picker also takes any text typed in as a colour of its own.
 * - `#hex`: in the same case, and as short as it was when the colour can
 *   be: `#abc` stays three digits, unless the pick needs six. The quotes
 *   are around it, not in it, and stay as they are.
 * - `rgb_color`: the three numbers, and nothing between them changed: the
 *   spaces of a list on one line, the lines and indent of a list of three.
 */
export function colorText(
  text: string,
  preview: ColorPreview,
  picked: PickedColor,
): string | undefined {
  if (preview.writing === "theme") {
    return "name" in picked && THEME_COLORS.has(picked.name)
      ? picked.name
      : undefined;
  }
  if (!("rgb" in picked) || !validRgb(picked.rgb)) {
    return undefined;
  }

  if (preview.writing === "hex") {
    return hexLike(text.slice(preview.from, preview.to), picked.rgb);
  }

  if (preview.writing === "rgb" && preview.numbers?.length === 3) {
    let written = "";
    let at = preview.from;
    preview.numbers.forEach(({ from, to }, index) => {
      written += text.slice(at, from) + String(picked.rgb[index]);
      at = to;
    });
    return written + text.slice(at, preview.to);
  }
  return undefined;
}

const validRgb = (rgb: readonly number[]) =>
  rgb.length === 3 &&
  rgb.every((part) => Number.isInteger(part) && part >= 0 && part <= 255);

/** A colour as `#hex`, in the case and the length of one written before. */
export function hexLike(written: string, rgb: RgbColor): string {
  const pairs = rgb.map((part) => part.toString(16).padStart(2, "0"));
  const short =
    written.length === 4 && pairs.every((pair) => pair[0] === pair[1]);
  const hex = `#${(short ? pairs.map((pair) => pair[0]) : pairs).join("")}`;

  // Capitals only when it was written in capitals: digits alone say nothing.
  const capitals = /[A-F]/.test(written) && !/[a-f]/.test(written);
  return capitals ? hex.toUpperCase() : hex;
}

// The preview widgets, one class each per copy of CodeMirror, like the
// inlay of `decorations.ts`.
const iconClasses = new WeakMap<object, new (icon: string) => object>();
const swatchClasses = new WeakMap<
  object,
  new (color: string, from: number, to: number, button?: SwatchButton) => object
>();

// What a swatch button does now: a swatch drawn anew in place keeps its
// element, and its focus, while what it opens can change.
const swatchButtons = new WeakMap<HTMLElement, SwatchButton>();

/** What makes a swatch a button: what it is called, and what it opens. */
export interface SwatchButton {
  label: string;
  /** Opens the picker. From the keyboard, the focus goes along. */
  open: (element: HTMLElement, keyboard: boolean) => void;
}

// How long an icon gets to show up, in steps that grow: a set loads its
// icons from the network the first time.
const ICON_CHECKS_IN_MS = [16, 50, 100, 200, 400, 800, 1600, 3200];

/**
 * The icon, drawn by Home Assistant's `ha-icon`. Hidden until it drew
 * something: for a name a set does not have, `ha-icon` draws an empty
 * square, and that is no preview.
 */
export function iconWidget(kit: DecorationKit, icon: string): object {
  let IconWidget = iconClasses.get(kit.WidgetType);
  if (!IconWidget) {
    IconWidget = class extends (kit.WidgetType as new () => object) {
      icon: string;

      constructor(icon: string) {
        super();
        this.icon = icon;
      }

      eq(other: { icon: string }): boolean {
        return other.icon === this.icon;
      }

      toDOM(): HTMLElement {
        const element = document.createElement("span");
        element.className = ICON_CLASS;
        element.setAttribute("aria-hidden", "true");
        if (!customElements.get("ha-icon")) {
          return element;
        }

        const haIcon = document.createElement("ha-icon") as HTMLElement & {
          icon?: string;
        };
        haIcon.icon = this.icon;
        element.append(haIcon);
        showOnceDrawn(element, haIcon, 0);
        return element;
      }

      // Nothing in it to select or to click: the editor handles every
      // event as it would on the text around it.
      ignoreEvent(): boolean {
        return false;
      }
    };
    iconClasses.set(kit.WidgetType, IconWidget);
  }
  return new IconWidget(icon);
}

/** Shows the preview once `ha-icon` drew a path, or gives up after a while. */
function showOnceDrawn(
  element: HTMLElement,
  haIcon: HTMLElement,
  step: number,
): void {
  setTimeout(() => {
    const drawn = (
      haIcon.shadowRoot?.querySelector("ha-svg-icon") as
        (Element & { path?: string }) | null
    )?.path;
    if (drawn) {
      element.dataset.drawn = "";
      return;
    }
    // Taken off the editor before it showed: scrolled away, or drawn anew.
    if (step > 0 && !element.isConnected) {
      return;
    }
    if (step + 1 < ICON_CHECKS_IN_MS.length) {
      showOnceDrawn(element, haIcon, step + 1);
    }
  }, ICON_CHECKS_IN_MS[step]);
}

/**
 * A swatch of a colour. Holds where the colour is written. With a button,
 * a select on it opens a colour picker. Without, it takes no events of its
 * own.
 */
export function swatchWidget(
  kit: DecorationKit,
  color: string,
  from: number,
  to: number,
  button?: SwatchButton,
): object {
  let Swatch = swatchClasses.get(kit.WidgetType);
  if (!Swatch) {
    Swatch = class extends (kit.WidgetType as new () => object) {
      color: string;
      from: number;
      to: number;
      button?: SwatchButton;

      constructor(
        color: string,
        from: number,
        to: number,
        button?: SwatchButton,
      ) {
        super();
        this.color = color;
        this.from = from;
        this.to = to;
        this.button = button;
      }

      eq(other: {
        color: string;
        from: number;
        to: number;
        button?: SwatchButton;
      }): boolean {
        return (
          other.color === this.color &&
          other.from === this.from &&
          other.to === this.to &&
          other.button?.label === this.button?.label
        );
      }

      toDOM(): HTMLElement {
        const element = document.createElement("span");
        element.className = COLOR_CLASS;
        element.style.backgroundColor = this.color;

        const { button } = this;
        if (!button) {
          element.setAttribute("aria-hidden", "true");
          return element;
        }

        element.classList.add(COLOR_BUTTON_CLASS);
        element.setAttribute("role", "button");
        labelButton(element, button);
        // A stop of Tab, and Enter or Space open it, like a button. The
        // arrows in the text pass over it: the focus is the editor's then.
        element.tabIndex = 0;
        // Not into the editor: no cursor placed, no focus taken from it.
        element.addEventListener("mousedown", (event) => {
          event.preventDefault();
        });
        element.addEventListener("click", (event) => {
          event.preventDefault();
          swatchButtons.get(element)?.open(element, false);
        });
        element.addEventListener("keydown", (event) => {
          if (event.key !== "Enter" && event.key !== " ") {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          swatchButtons.get(element)?.open(element, true);
        });
        return element;
      }

      // Another colour, or the same one moved: the element stays, so a
      // swatch with the focus keeps it after a pick from the keyboard.
      // Only a swatch that turns into a button, or back, is drawn anew.
      updateDOM(element: HTMLElement): boolean {
        if (
          element.classList.contains(COLOR_BUTTON_CLASS) !==
          (this.button !== undefined)
        ) {
          return false;
        }
        element.style.backgroundColor = this.color;
        if (this.button) {
          labelButton(element, this.button);
        }
        return true;
      }

      // A plain swatch: a select on it places the cursor, as on the text
      // around it. A button handles its own.
      ignoreEvent(): boolean {
        return this.button !== undefined;
      }
    };
    swatchClasses.set(kit.WidgetType, Swatch);
  }
  return new Swatch(color, from, to, button);
}

/** What a swatch button is called, and what it opens. */
function labelButton(element: HTMLElement, button: SwatchButton): void {
  element.setAttribute("aria-label", button.label);
  element.title = button.label;
  swatchButtons.set(element, button);
}

// In the line, never of it: not selectable, and nothing to select but a
// swatch that opens a picker. The border is the colour of the text, faint,
// so a white swatch shows on a light editor and a black one on a dark
// editor.
const THEME = {
  [`.${ICON_CLASS}`]: {
    display: "none",
    marginRight: "4px",
    verticalAlign: "text-bottom",
    "--mdc-icon-size": "1.15em",
    userSelect: "none",
    pointerEvents: "none",
  },
  [`.${ICON_CLASS}[data-drawn]`]: {
    display: "inline-flex",
  },
  [`.${COLOR_CLASS}`]: {
    display: "inline-block",
    width: "0.85em",
    height: "0.85em",
    marginRight: "4px",
    verticalAlign: "-0.1em",
    borderRadius: "3px",
    border: "1px solid rgba(var(--rgb-primary-text-color, 0, 0, 0), 0.4)",
    boxSizing: "border-box",
    userSelect: "none",
    pointerEvents: "none",
  },
  [`.${COLOR_BUTTON_CLASS}`]: {
    pointerEvents: "auto",
    cursor: "pointer",
  },
  [`.${COLOR_BUTTON_CLASS}:hover`]: {
    borderColor: "var(--primary-text-color, #000)",
  },
};

/**
 * A list of previews as one text, to tell whether two lists are the same.
 * With what a swatch can be picked by: a swatch turns into a button once a
 * picker comes along.
 */
const keyOf = (
  previews: Preview[],
  button: (preview: ColorPreview) => boolean,
) =>
  previews
    .map((preview) =>
      preview.kind === "icon"
        ? `${preview.at}\u0000i\u0000${preview.icon}`
        : `${preview.at}\u0000c\u0000${preview.color}\u0000${preview.from}\u0000${preview.to}\u0000${button(preview)}`,
    )
    .join("\u0001");

/**
 * Adds the previews to an editor. Returns what to call when the switch
 * flipped, the editor changed, or a set of icons came along: cheap when
 * nothing did. Undefined when the editor's CodeMirror is not what Spook
 * expects.
 */
export function installPreviews(
  editor: CodeEditorElement,
  view: any,
  codemirror: any,
  options: PreviewsOptions,
): (() => void) | undefined {
  const layer = installDecorationLayer(view, codemirror, THEME);
  if (!layer) {
    return undefined;
  }
  const { Decoration, EditorView, StateEffect } = layer.kit;

  // The previews drawn, as one text. Undefined once an edit moved them.
  let drawn: string | undefined = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  // What the previews were last found with. A set of icons can be
  // registered after the editor opened, a picker loaded, a string come in.
  let seen: unknown[] = [];

  // What a swatch button is called: none until Spook's strings are in,
  // and no button before that.
  // Asked again on a later refresh when the strings did not come in, but
  // not more often than once a while.
  let label: string | undefined;
  let labelAsked = false;
  let labelFailedAt = -Infinity;
  const askLabel = () => {
    if (
      label !== undefined ||
      labelAsked ||
      Date.now() - labelFailedAt < LABEL_RETRY_IN_MS
    ) {
      return;
    }
    labelAsked = true;
    options
      .strings()
      .then((localize) => {
        label = localize(options.stringKey("color_picker.label")) || undefined;
        refresh();
      })
      .catch(() => {
        // No strings, no buttons: the swatches stay swatches, for now.
        labelFailedAt = Date.now();
      })
      .finally(() => {
        labelAsked = false;
      });
  };

  const shown = () =>
    options.kinds().size > 0 && !editor.readOnly && editor.mode === "yaml";
  const sources = () => [
    [...options.kinds()].join(" "),
    editor.mode,
    editor.readOnly,
    [...knownIconSets()].sort().join(" "),
    label,
    pickerAvailable("theme"),
    pickerAvailable("rgb"),
  ];

  const hasButton = (preview: ColorPreview) =>
    label !== undefined &&
    preview.writing !== undefined &&
    pickerAvailable(PICKERS[preview.writing]);

  // The picker that is open, and where the colour it opened on is now.
  // Edits around it while it is open move it along.
  let picking:
    | { from: number; to: number; written: string; picker?: OpenColorPicker }
    | undefined;
  let lastPicker: OpenColorPicker | undefined;

  const open = (element: HTMLElement, keyboard: boolean) => {
    // A select on the swatch that opened the picker closed it: it stays
    // closed.
    if (lastPicker?.closedBy(element)) {
      lastPicker = undefined;
      return;
    }
    if (!shown() || label === undefined) {
      return;
    }

    // Found again in the text as it is now: the swatch can be a moment
    // behind an edit.
    let at: number;
    try {
      at = view.posAtDOM(element);
    } catch {
      return;
    }
    const text = view.state.doc.toString();
    const preview = findPreviews(
      text,
      knownIconSets(),
      MAX_PREVIEWS,
      options.kinds(),
    ).find(
      (candidate): candidate is ColorPreview =>
        candidate.kind === "color" &&
        candidate.at === at &&
        hasButton(candidate),
    );
    if (!preview?.writing) {
      return;
    }

    const written = text.slice(preview.from, preview.to);
    const writing = preview.writing;
    const kind = PICKERS[writing];
    const spot: NonNullable<typeof picking> = {
      from: preview.from,
      to: preview.to,
      written,
    };
    picking = spot;
    spot.picker = openColorPicker({
      kind,
      value: kind === "theme" ? written : rgbOf(text, preview),
      // Under the colour, wherever it is now. Scrolled out of the editor's
      // reach, and the picker closes.
      anchor: () =>
        view.dom?.isConnected ? view.coordsAtPos(spot.from) : undefined,
      host: view.dom.parentNode ?? editor,
      opener: element,
      keyboard,
      label,
      hass: options.hass,
      picked: (color) => write(spot.from, spot.to, written, writing, color),
      closed: () => {
        if (picking === spot) {
          picking = undefined;
        }
      },
    });
    lastPicker = spot.picker;
  };

  /**
   * Writes a pick, when the colour is still there exactly as the picker
   * opened on it, written the same way. Anything else changed it since,
   * and what is there now is not Spook's to overwrite.
   */
  const write = (
    from: number,
    to: number,
    written: string,
    writing: ColorWriting,
    color: PickedColor,
  ) => {
    if (!shown() || !view.dom?.isConnected) {
      return;
    }
    const text = view.state.doc.toString();
    if (text.slice(from, to) !== written) {
      return;
    }
    const preview = findPreviews(
      text,
      knownIconSets(),
      MAX_PREVIEWS,
      options.kinds(),
    ).find(
      (candidate): candidate is ColorPreview =>
        candidate.kind === "color" &&
        candidate.from === from &&
        candidate.to === to &&
        candidate.writing === writing,
    );
    const insert = preview && colorText(text, preview, color);
    if (insert === undefined || insert === written) {
      return;
    }

    // Its own undo step: a change without a user event joins the typing
    // just before it in CodeMirror's history, and a completion's does not.
    view.dispatch({
      changes: { from, to, insert },
      userEvent: "input.complete",
    });
    // And typing right after it does not join it either: the history joins
    // typing only to a change with no selection after it. `isolateHistory`
    // would say it plainly, but Home Assistant does not hand it over.
    view.dispatch({ selection: view.state.selection, userEvent: "select" });
  };

  const button: SwatchButton["open"] = open;

  const draw = () => {
    timer = undefined;
    if (!view.dom?.isConnected) {
      return;
    }

    seen = sources();
    const kinds = options.kinds();
    const previews = shown()
      ? findPreviews(
          view.state.doc.toString(),
          knownIconSets(),
          MAX_PREVIEWS,
          kinds,
        )
      : [];

    // Switched off, read-only or no YAML any more: no picker either.
    if (!shown() || !kinds.has("color")) {
      picking?.picker?.close();
    }

    const key = keyOf(previews, hasButton);
    if (key === drawn) {
      return;
    }
    drawn = key;
    layer.set(
      previews.map((preview) =>
        Decoration.widget({
          widget:
            preview.kind === "icon"
              ? iconWidget(layer.kit, preview.icon)
              : swatchWidget(
                  layer.kit,
                  preview.color,
                  preview.from,
                  preview.to,
                  hasButton(preview) && label !== undefined
                    ? { label, open: button }
                    : undefined,
                ),
          side: -1,
        }).range(preview.at),
      ),
    );
  };

  view.dispatch({
    effects: StateEffect.appendConfig.of(
      EditorView.updateListener.of((update: any) => {
        if (update.docChanged) {
          // The colour a picker is open on moves along with the edit.
          if (picking) {
            picking.from = update.changes.mapPos(picking.from, 1);
            picking.to = update.changes.mapPos(picking.to, -1);
          }
          // Edited or gone: nothing left to pick for.
          if (
            picking &&
            update.state.doc.sliceString(picking.from, picking.to) !==
              picking.written
          ) {
            picking.picker?.close();
          }

          // What is drawn moved with the edit, and can sit somewhere else
          // than the same previews would go now. Drawn anew whatever
          // comes out, a moment after typing stops.
          drawn = undefined;
          clearTimeout(timer);
          timer = setTimeout(draw, REDRAW_DELAY_IN_MS);
        }

        // A line above it came or went, or the editor grew: the picker
        // goes where its colour is now, once the editor is measured.
        if (
          picking &&
          (update.docChanged ||
            update.geometryChanged ||
            update.viewportChanged)
        ) {
          const { picker } = picking;
          view.requestMeasure({ read: () => picker?.place() });
        }
      }),
    ),
  });

  const refresh = () => {
    askLabel();
    if (timer !== undefined) {
      return;
    }
    const now = sources();
    if (now.some((source, index) => source !== seen[index])) {
      timer = setTimeout(draw, REDRAW_DELAY_IN_MS);
    }
  };

  askLabel();
  // Held weakly by `color-picker.ts`: alive as long as the editor keeps
  // its refresh.
  whenPickersDefined(refresh);
  draw();
  return refresh;
}
