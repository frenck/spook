/**
 * The colour picker behind a swatch of `previews.ts`: a small popover at
 * the swatch with Home Assistant's own picker in it.
 *
 * - A colour of the theme, like `amber`: Home Assistant's `ha-color-picker`,
 *   the list of theme colours a card editor shows.
 * - A colour as `#rrggbb` or as `rgb_color`: Home Assistant's RGB
 *   selector, `ha-selector` with `color_rgb`, the one its action editor
 *   shows for `rgb_color`: the colour input of the browser.
 *
 * Spook cannot load what Home Assistant keeps in chunks of its own. What
 * `ha-selector` loads for a selector is the way in: it is on the pages
 * with a code editor, and it loads the picker of the selector it is
 * handed. The colour wheel of a light is not one of those: Home Assistant
 * loads it only with the more info of a light, so Spook leaves it be.
 * When none of them is on the page, there is nothing to pick with, and the
 * swatch stays a swatch.
 *
 * A popover, not the colour dialog of the browser straight from the
 * swatch: that dialog opens from an input that is on screen, deep in
 * Home Assistant's elements, and only once the selector is loaded.
 *
 * This file only picks. What is written, and whether it still fits, is up
 * to `previews.ts`.
 */
import type { HomeAssistant } from "@spook/shared/hass";

/** A colour of the theme, by its name, or a colour by its red, green and blue. */
export type PickedColor = { name: string } | { rgb: RgbColor };

export type RgbColor = [number, number, number];

/** What a picker shows: the list of theme colours, or red, green and blue. */
export type PickerKind = "theme" | "rgb";

type Anchor = Pick<DOMRect, "top" | "bottom" | "left">;

export interface ColorPickerOptions {
  kind: PickerKind;
  /** The colour written now: a name of the theme, or red, green and blue. */
  value: string | RgbColor;
  /**
   * Where the popover goes: under this, or above when there is no room.
   * Undefined when the colour is no longer on screen: then it closes.
   */
  anchor: () => Anchor | null | undefined;
  /** Where the popover lives: next to the editor, inside the page. */
  host: Node;
  /** The swatch it opened from. */
  opener: Element;
  /**
   * Opened from the keyboard: the focus goes into the picker, and back to
   * the swatch once it closes.
   */
  keyboard?: boolean;
  /** What the popover is called, for a screen reader. */
  label: string;
  hass: () => HomeAssistant | undefined;
  /** Called once, with what was picked. Not when closed without a pick. */
  picked: (color: PickedColor) => void;
  /** Called once the popover is gone, picked or not. */
  closed: () => void;
}

export interface OpenColorPicker {
  close(): void;
  /**
   * Places it at its colour again: after an edit moved the colour. Closes
   * it when the colour is out of sight.
   */
  place(): void;
  /**
   * Whether a select on this swatch just closed it: the swatch that opened
   * it, selected again. Then the select does not open it again.
   */
  closedBy(element: Element): boolean;
}

const POPOVER_CLASS = "spook-color-picker";
const GAP_IN_PX = 6;

// What Home Assistant's pickers send that its own elements around the
// editor would take for theirs: `ha-yaml-editor` reads a `value-changed`
// that reaches it as the new text. None of it leaves the popover.
const KEPT_INSIDE = [
  "value-changed",
  "picker-opened",
  "picker-closed",
  "change",
  "input",
  "keydown",
  "keyup",
];

// One popover on the page at a time.
let current: OpenColorPicker | undefined;

const defined = (tag: string) => customElements.get(tag) !== undefined;

/** Whether one of Home Assistant's pickers for this kind is on the page. */
export function pickerAvailable(kind: PickerKind): boolean {
  return kind === "theme"
    ? defined("ha-color-picker") || defined("ha-selector")
    : defined("ha-selector");
}

// The pickers Spook can use, as far as Home Assistant loaded them.
const PICKER_TAGS = ["ha-color-picker", "ha-selector"];

// What to call once a picker comes along, held weakly: an editor that
// closes takes its own along, while the tags are waited for once a page.
const waitingForPickers = new Set<WeakRef<() => void>>();
let watchingPickers = false;

/**
 * Calls back once a picker Spook can use comes along: Home Assistant loads
 * them when a page or a dialog needs them. Held weakly: the caller keeps
 * the callback alive as long as it wants to hear.
 */
export function whenPickersDefined(callback: () => void): void {
  if (PICKER_TAGS.every(defined)) {
    return;
  }
  waitingForPickers.add(new WeakRef(callback));
  if (watchingPickers) {
    return;
  }
  watchingPickers = true;

  const notify = () => {
    for (const reference of waitingForPickers) {
      const waiting = reference.deref();
      if (waiting) {
        waiting();
      } else {
        waitingForPickers.delete(reference);
      }
    }
    // All of them in: nothing left to wait for.
    if (PICKER_TAGS.every(defined)) {
      waitingForPickers.clear();
    }
  };
  for (const tag of PICKER_TAGS) {
    if (!defined(tag)) {
      customElements.whenDefined(tag).then(notify, () => {});
    }
  }
}

/** Opens the picker, and closes the one open before. */
export function openColorPicker(options: ColorPickerOptions): OpenColorPicker {
  current?.close();

  const picker = pickerElement(options);
  const popover = document.createElement("div");
  popover.className = POPOVER_CLASS;
  popover.setAttribute("role", "dialog");
  popover.setAttribute("aria-label", options.label);
  // Takes the focus from the keyboard, not by Tab: Home Assistant's
  // pickers do not hand their focus on to the field inside.
  popover.tabIndex = -1;
  Object.assign(popover.style, POPOVER_STYLE);
  popover.append(picker);

  let done = false;
  let closedByOpener = false;
  let resized: ResizeObserver | undefined;

  // The window the editor is in. Not always Home Assistant's: the preview
  // in Spook's panel sits in a frame, and a press, a key or a scroll in
  // there never reaches the window of the page around it.
  const view = options.host.ownerDocument?.defaultView ?? window;

  // Every root from the editor's up to the page: a scroll inside a shadow
  // root, like the editor's own, never reaches the window.
  const roots: (Document | ShadowRoot)[] = [];
  for (
    let root = options.host.getRootNode() as Document | ShadowRoot;
    ;
    root = (root as ShadowRoot).host.getRootNode() as Document | ShadowRoot
  ) {
    roots.push(root);
    if (!(root instanceof ShadowRoot)) {
      break;
    }
  }
  const handle: OpenColorPicker = {
    close: () => close(),
    place: () => {
      if (!done) {
        place();
      }
    },
    closedBy: (element) => closedByOpener && element === options.opener,
  };
  current = handle;

  const close = () => {
    if (done) {
      return;
    }
    done = true;
    view.removeEventListener("pointerdown", outside, true);
    view.removeEventListener("keydown", escape, true);
    view.removeEventListener("scroll", place, true);
    view.removeEventListener("resize", place);
    for (const root of roots) {
      root.removeEventListener("scroll", place, true);
    }
    resized?.disconnect();
    const hadFocus = popover.contains(
      (popover.getRootNode() as Document | ShadowRoot).activeElement,
    );
    popover.remove();
    if (current === handle) {
      current = undefined;
    }
    if (options.keyboard && hadFocus && options.opener.isConnected) {
      (options.opener as HTMLElement).focus?.();
    }
    options.closed();
  };

  const place = () => {
    const anchor = options.anchor();
    if (!anchor || anchor.bottom < 0 || anchor.top > view.innerHeight) {
      close();
      return;
    }
    const { top, left } = placement(
      anchor,
      popover.getBoundingClientRect(),
      view.innerWidth,
      view.innerHeight,
    );
    popover.style.top = `${top}px`;
    popover.style.left = `${left}px`;
  };

  // A select anywhere else closes it. One on the swatch that opened it too:
  // the swatch asks `closedBy` on the click of that same press, and does
  // not open it again. A press that ends elsewhere has no click: the next
  // press opens it as usual.
  const outside = (event: Event) => {
    const path = event.composedPath();
    if (path.includes(popover)) {
      return;
    }
    closedByOpener = path.includes(options.opener);
    if (closedByOpener) {
      const forget = () => {
        view.removeEventListener("pointerup", forget, true);
        view.removeEventListener("pointercancel", forget, true);
        // After the click of this press, which comes right after.
        setTimeout(() => {
          closedByOpener = false;
        });
      };
      view.addEventListener("pointerup", forget, true);
      view.addEventListener("pointercancel", forget, true);
    }
    close();
  };

  // Escape closes it, wherever the focus is, before a dialog around the
  // editor takes it as its own. Inside, a list of the picker that is open
  // takes it first.
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.composedPath().includes(popover)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  popover.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      close();
    }
  });

  picker.addEventListener("value-changed", (event) => {
    const color = pickedColor(options, (event as CustomEvent).detail?.value);
    if (!color || done) {
      return;
    }
    options.picked(color);
    close();
  });
  for (const type of KEPT_INSIDE) {
    popover.addEventListener(type, (event) => event.stopPropagation());
  }

  options.host.appendChild(popover);
  // In the top layer, over a dialog and out of anything that clips the
  // editor. A browser without popovers draws it fixed, over the page.
  if (typeof popover.showPopover === "function") {
    popover.setAttribute("popover", "manual");
    popover.showPopover();
  }
  place();
  // Nowhere to go: the editor scrolled the colour away, or is gone.
  if (done) {
    return handle;
  }

  // Home Assistant's elements draw themselves a moment later, and a list
  // that opens makes the popover grow: placed again whenever it does.
  if (typeof ResizeObserver === "function") {
    resized = new ResizeObserver(place);
    resized.observe(popover);
  }

  view.addEventListener("pointerdown", outside, true);
  view.addEventListener("keydown", escape, true);
  view.addEventListener("scroll", place, true);
  view.addEventListener("resize", place);
  for (const root of roots) {
    root.addEventListener("scroll", place, true);
  }

  // From the keyboard, the popover takes the focus once the picker drew
  // itself, like a dialog does: Tab goes on into the picker.
  if (options.keyboard) {
    requestAnimationFrame(() => {
      if (!done) {
        popover.focus();
      }
    });
  }
  return handle;
}

/** The element of Home Assistant's that picks, set to the colour written now. */
function pickerElement(options: ColorPickerOptions): HTMLElement {
  const hass = options.hass();

  if (options.kind === "theme") {
    const name = options.value as string;
    // Required: no button that clears the field, as there is nothing to
    // write for a cleared one.
    if (defined("ha-color-picker")) {
      return Object.assign(document.createElement("ha-color-picker"), {
        value: name,
        required: true,
      });
    }
    // The selector of a card editor, which loads `ha-color-picker`.
    return Object.assign(document.createElement("ha-selector"), {
      hass,
      selector: { ui_color: {} },
      value: name,
      required: true,
    });
  }

  return Object.assign(document.createElement("ha-selector"), {
    hass,
    selector: { color_rgb: {} },
    value: options.value,
    required: false,
  });
}

/**
 * What a picker's `value-changed` says, as a colour. Nothing for anything
 * else, like a cleared field.
 */
export function pickedColor(
  options: Pick<ColorPickerOptions, "kind" | "value">,
  value: unknown,
): PickedColor | undefined {
  if (options.kind === "theme") {
    return typeof value === "string" && value ? { name: value } : undefined;
  }

  // The RGB selector: red, green and blue.
  if (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)
  ) {
    return { rgb: value as RgbColor };
  }
  return undefined;
}

/**
 * Where the popover goes: under the anchor, or above it when there is no
 * room under it, and always inside the window.
 */
export function placement(
  anchor: Anchor,
  size: Pick<DOMRect, "width" | "height">,
  windowWidth: number,
  windowHeight: number,
): { top: number; left: number } {
  let top = anchor.bottom + GAP_IN_PX;
  if (
    top + size.height > windowHeight - GAP_IN_PX &&
    anchor.top - GAP_IN_PX - size.height >= GAP_IN_PX
  ) {
    top = anchor.top - GAP_IN_PX - size.height;
  }

  const clamp = (at: number, room: number) =>
    Math.max(GAP_IN_PX, Math.min(at, room - GAP_IN_PX));

  return {
    top: clamp(top, windowHeight - size.height),
    left: clamp(anchor.left, windowWidth - size.width),
  };
}

// A card of Home Assistant's, light and dark alike: the page's variables.
const POPOVER_STYLE: Partial<CSSStyleDeclaration> = {
  position: "fixed",
  inset: "auto",
  margin: "0",
  zIndex: "8",
  boxSizing: "border-box",
  // Never wider than the window: on a narrow one, as wide as it allows.
  minWidth: "min(260px, calc(100vw - 12px))",
  maxWidth: "calc(100vw - 12px)",
  padding: "12px",
  border: "1px solid var(--divider-color, rgba(0, 0, 0, 0.12))",
  borderRadius:
    "var(--ha-card-border-radius, var(--ha-border-radius-lg, 12px))",
  background: "var(--card-background-color, var(--ha-card-background, #fff))",
  color: "var(--primary-text-color, #212121)",
  boxShadow:
    "var(--ha-box-shadow-l, 0 6px 12px -3px rgba(0, 0, 0, 0.12), 0 16px 32px -6px rgba(0, 0, 0, 0.2))",
  overflow: "visible",
};
