import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  type ColorPickerOptions,
  openColorPicker,
  pickedColor,
  pickerAvailable,
  placement,
  whenPickersDefined,
} from "../src/code-editor/color-picker";

/* eslint-disable @typescript-eslint/no-explicit-any -- fakes of Home
   Assistant's elements, as loose as the real ones are to Spook. */

// Home Assistant's elements, as far as Spook reads them: properties set,
// and a `value-changed` sent, bubbling and composed like `fireEvent` does.
class FakeElement extends HTMLElement {
  send(value: unknown) {
    this.dispatchEvent(
      new CustomEvent("value-changed", {
        detail: { value },
        bubbles: true,
        composed: true,
      }),
    );
  }
}
const define = (tag: string) => {
  if (!customElements.get(tag)) {
    customElements.define(tag, class extends FakeElement {});
  }
};

const ANCHOR = { top: 100, bottom: 116, left: 40 };

const open = (overrides: Partial<ColorPickerOptions> = {}) => {
  const host = document.createElement("div");
  document.body.append(host);
  const opener = document.createElement("span");
  document.body.append(opener);
  const picked = vi.fn();
  const closed = vi.fn();
  const picker = openColorPicker({
    kind: "theme",
    value: "amber",
    anchor: () => ANCHOR,
    host,
    opener,
    label: "Pick a color",
    hass: () => undefined,
    picked,
    closed,
    ...overrides,
  });
  const popover = ((overrides.host as ParentNode) ?? host).querySelector(
    ".spook-color-picker",
  ) as HTMLElement;
  const element = popover?.firstElementChild as FakeElement &
    Record<string, any>;
  return { host, opener, picked, closed, picker, popover, element };
};

afterEach(() => {
  document.body.replaceChildren();
});

// In this order: an element defined stays defined.
describe("loading Home Assistant's pickers", () => {
  it("has no picker while Home Assistant loaded none", () => {
    expect(pickerAvailable("theme")).toBe(false);
    expect(pickerAvailable("rgb")).toBe(false);
  });

  it("calls back when a picker comes along, watching once a page", async () => {
    const watched = vi.spyOn(customElements, "whenDefined");
    const first = vi.fn();
    const second = vi.fn();
    whenPickersDefined(first);
    whenPickersDefined(second);
    // One wait for each of the two tags, however many editors ask.
    expect(watched).toHaveBeenCalledTimes(2);
    watched.mockRestore();

    define("ha-selector");
    await Promise.resolve();
    await Promise.resolve();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("picks with the selectors of `ha-selector` before the pickers are in", () => {
    define("ha-selector");
    expect(pickerAvailable("theme")).toBe(true);
    expect(pickerAvailable("rgb")).toBe(true);

    const theme = open();
    expect(theme.element.localName).toBe("ha-selector");
    expect(theme.element.selector).toEqual({ ui_color: {} });
    expect(theme.element.value).toBe("amber");
    theme.picker.close();

    const rgb = open({ kind: "rgb", value: [255, 152, 0] });
    expect(rgb.element.localName).toBe("ha-selector");
    expect(rgb.element.selector).toEqual({ color_rgb: {} });
    expect(rgb.element.value).toEqual([255, 152, 0]);
    rgb.element.send([1, 2, 3]);
    expect(rgb.picked).toHaveBeenCalledWith({ rgb: [1, 2, 3] });
  });

  it("picks with the theme list once Home Assistant has it, and red, green and blue with the selector", () => {
    define("ha-color-picker");
    // Loaded by Home Assistant with the more info of a light, and never
    // Spook's to use.
    define("ha-hs-color-picker");

    const theme = open();
    expect(theme.element.localName).toBe("ha-color-picker");
    expect(theme.element.value).toBe("amber");
    expect(theme.element.required).toBe(true);
    theme.picker.close();

    const rgb = open({ kind: "rgb", value: [128, 0, 0] });
    expect(rgb.element.localName).toBe("ha-selector");
    expect(rgb.element.selector).toEqual({ color_rgb: {} });
    expect(rgb.element.value).toEqual([128, 0, 0]);
  });
});

describe("the popover", () => {
  // What the tests of this part open, whatever ran before.
  beforeAll(() => {
    define("ha-selector");
    define("ha-color-picker");
  });

  it("is a dialog at the swatch, named for a screen reader", () => {
    const { popover } = open();
    expect(popover.getAttribute("role")).toBe("dialog");
    expect(popover.getAttribute("aria-label")).toBe("Pick a color");
    expect(popover.style.position).toBe("fixed");
    expect(popover.style.top).toBe(`${ANCHOR.bottom + 6}px`);
    expect(popover.style.left).toBe(`${ANCHOR.left}px`);
    // Never wider than a narrow window.
    expect(popover.style.maxWidth).toBe("calc(100vw - 12px)");
  });

  it("follows a scroll inside the editor, which never reaches the window", () => {
    const outer = document.createElement("div");
    document.body.append(outer);
    const shadow = outer.attachShadow({ mode: "open" });
    const host = document.createElement("div");
    shadow.append(host);
    const scroller = document.createElement("div");
    shadow.append(scroller);

    let anchor: typeof ANCHOR | null = ANCHOR;
    const { closed, popover } = open({ host, anchor: () => anchor });
    anchor = { top: 300, bottom: 316, left: 80 };
    scroller.dispatchEvent(new Event("scroll"));
    expect(popover.style.top).toBe("322px");
    expect(popover.style.left).toBe("80px");

    // Scrolled out of sight: gone.
    anchor = null;
    scroller.dispatchEvent(new Event("scroll"));
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("hands over a pick once, and closes", () => {
    const { element, picked, closed, host } = open();
    element.send("teal");
    element.send("red");
    expect(picked).toHaveBeenCalledTimes(1);
    expect(picked).toHaveBeenCalledWith({ name: "teal" });
    expect(closed).toHaveBeenCalledTimes(1);
    expect(host.querySelector(".spook-color-picker")).toBeNull();
  });

  it("keeps the picker's events to itself: the editor would take them for its text", () => {
    const { element, host } = open();
    const around = vi.fn();
    host.addEventListener("value-changed", around);
    element.send("teal");
    expect(around).not.toHaveBeenCalled();
  });

  it("hands over nothing for a cleared field", () => {
    const { element, picked, closed } = open();
    element.send(undefined);
    element.send("");
    expect(picked).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
  });

  it("closes on Escape without a pick, before a dialog around takes it", () => {
    const { picked, closed } = open();
    const dialog = vi.fn();
    window.addEventListener("keydown", dialog);
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(escape);
    window.removeEventListener("keydown", dialog);

    expect(closed).toHaveBeenCalledTimes(1);
    expect(picked).not.toHaveBeenCalled();
    expect(escape.defaultPrevented).toBe(true);
    expect(dialog).not.toHaveBeenCalled();
  });

  it("closes on Escape inside it", () => {
    const { element, closed } = open();
    element.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        composed: true,
      }),
    );
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("closes on a select outside it, and says when that was its swatch", () => {
    const first = open();
    first.element.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, composed: true }),
    );
    expect(first.closed).not.toHaveBeenCalled();

    document.body.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
    expect(first.closed).toHaveBeenCalledTimes(1);
    expect(first.picked).not.toHaveBeenCalled();
    expect(first.picker.closedBy(first.opener)).toBe(false);

    const second = open();
    second.opener.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
    expect(second.picker.closedBy(second.opener)).toBe(true);
    expect(second.picker.closedBy(first.opener)).toBe(false);
  });

  it("listens to the window of the frame it is in, like the preview in Spook's panel", () => {
    // happy-dom loads no frames: a document of its own, with a window of
    // its own that is smaller than this page's.
    const frameDocument = document.implementation.createHTMLDocument();
    const frameWindow = Object.assign(new EventTarget(), {
      innerWidth: 400,
      innerHeight: 300,
    });
    Object.defineProperty(frameDocument, "defaultView", {
      value: frameWindow,
    });
    const inFrame = () => {
      const host = frameDocument.body.appendChild(
        frameDocument.createElement("div"),
      );
      return open({ host });
    };

    // A press or a key on Home Assistant's page is none in the frame.
    const first = inFrame();
    window.dispatchEvent(new PointerEvent("pointerdown"));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(first.closed).not.toHaveBeenCalled();

    frameWindow.dispatchEvent(new PointerEvent("pointerdown"));
    expect(first.closed).toHaveBeenCalledTimes(1);

    const second = inFrame();
    frameWindow.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", cancelable: true }),
    );
    expect(second.closed).toHaveBeenCalledTimes(1);

    // Out of sight of the frame, however tall the page around it is.
    const third = open({
      host: frameDocument.body.appendChild(frameDocument.createElement("div")),
      anchor: () => ({ top: 320, bottom: 336, left: 40 }),
    });
    expect(third.closed).toHaveBeenCalledTimes(1);
  });

  it("goes where its colour is now when asked, and closes when it is out of sight", () => {
    let anchor: typeof ANCHOR | null = ANCHOR;
    const { closed, popover, picker } = open({ anchor: () => anchor });
    anchor = { top: 140, bottom: 156, left: 40 };
    picker.place();
    expect(popover.style.top).toBe("162px");

    anchor = null;
    picker.place();
    expect(closed).toHaveBeenCalledTimes(1);
    // Closed: asked again, nothing happens.
    anchor = { top: 300, bottom: 316, left: 40 };
    picker.place();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(popover.style.top).toBe("162px");
  });

  it("forgets its swatch closed it once that press ended elsewhere", () => {
    vi.useFakeTimers();
    try {
      const { opener, picker } = open();
      opener.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      document.body.dispatchEvent(
        new PointerEvent("pointerup", { bubbles: true }),
      );
      // Still known to the click of that very press.
      expect(picker.closedBy(opener)).toBe(true);

      // No click came: the next press of the swatch opens it again.
      vi.runAllTimers();
      expect(picker.closedBy(opener)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes the focus when opened from the keyboard, and hands it back", () => {
    vi.useFakeTimers();
    try {
      const { element, opener, popover } = open({ keyboard: true });
      const focused = vi.spyOn(popover, "focus");
      const returned = vi.spyOn(opener, "focus");
      vi.advanceTimersToNextFrame();
      expect(focused).toHaveBeenCalledTimes(1);

      element.tabIndex = 0;
      element.focus();
      element.send("teal");
      expect(returned).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the focus be when opened with the mouse", () => {
    vi.useFakeTimers();
    try {
      const { element, opener, popover } = open();
      const focused = vi.spyOn(popover, "focus");
      const returned = vi.spyOn(opener, "focus");
      vi.advanceTimersToNextFrame();
      expect(focused).not.toHaveBeenCalled();

      element.tabIndex = 0;
      element.focus();
      element.send("teal");
      expect(returned).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is one on the page: opening another closes the first", () => {
    const first = open();
    const second = open();
    expect(first.closed).toHaveBeenCalledTimes(1);
    expect(second.closed).not.toHaveBeenCalled();
  });

  it("does not open where the colour is out of sight", () => {
    const { closed, host } = open({ anchor: () => null });
    expect(closed).toHaveBeenCalledTimes(1);
    expect(host.querySelector(".spook-color-picker")).toBeNull();

    const below = open({
      anchor: () => ({ top: 5000, bottom: 5016, left: 0 }),
    });
    expect(below.closed).toHaveBeenCalledTimes(1);
  });
});

describe("pickedColor", () => {
  it("takes a name of the theme list", () => {
    const theme = { kind: "theme" as const, value: "amber" };
    expect(pickedColor(theme, "teal")).toEqual({ name: "teal" });
    expect(pickedColor(theme, undefined)).toBeUndefined();
    expect(pickedColor(theme, ["teal"])).toBeUndefined();
  });

  it("takes red, green and blue of the RGB selector, whole and in range", () => {
    const rgb = {
      kind: "rgb" as const,
      value: [1, 2, 3] as [number, number, number],
    };
    expect(pickedColor(rgb, [10, 20, 30])).toEqual({ rgb: [10, 20, 30] });
    expect(pickedColor(rgb, [10, 20, 300])).toBeUndefined();
    expect(pickedColor(rgb, [10, 20, 3.5])).toBeUndefined();
    expect(pickedColor(rgb, "#ff0000")).toBeUndefined();
    expect(pickedColor(rgb, [120, 1])).toBeUndefined();
  });
});

describe("placement", () => {
  const size = { width: 260, height: 300 };

  it("goes under the colour", () => {
    expect(placement(ANCHOR, size, 1000, 800)).toEqual({ top: 122, left: 40 });
  });

  it("goes above it when there is no room under it", () => {
    expect(
      placement({ top: 700, bottom: 716, left: 40 }, size, 1000, 800),
    ).toEqual({ top: 394, left: 40 });
  });

  it("stays inside the window", () => {
    expect(
      placement({ top: 100, bottom: 116, left: 900 }, size, 1000, 800),
    ).toEqual({ top: 122, left: 734 });
    expect(
      placement({ top: 200, bottom: 216, left: 0 }, size, 400, 350),
    ).toEqual({ top: 44, left: 6 });
  });
});
