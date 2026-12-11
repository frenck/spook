import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ALL_PREVIEW_KINDS,
  colorText,
  findPreviews,
  hexLike,
  iconWidget,
  installPreviews,
  knownIconSets,
  MAX_PREVIEWS,
  type Preview,
  rgbOf,
  swatchWidget,
} from "../src/code-editor/previews";

/* eslint-disable @typescript-eslint/no-explicit-any -- a fake of Home
   Assistant's CodeMirror, as loose as the real one is to Spook. */

// The layer draws into `drawn`: what decorations.ts would hand CodeMirror.
const drawn: unknown[][] = [];
vi.mock("../src/code-editor/decorations", () => ({
  installDecorationLayer: () => ({
    kit: {
      Decoration: {
        widget: ({ widget }: any) => ({
          range: (at: number) => ({ at, ...widget }),
        }),
      },
      EditorView: { updateListener: { of: (listener: unknown) => listener } },
      StateEffect: { appendConfig: { of: (extension: unknown) => extension } },
      WidgetType: class {},
    },
    set: (decorations: unknown[]) => drawn.push(decorations),
  }),
}));

// Which of Home Assistant's pickers are on the page, and the pickers the
// swatches opened: what `color-picker.ts` would show.
const pickers = { theme: false, rgb: false };
const opened: {
  options: any;
  closed: boolean;
  close: () => void;
  closedBy: () => boolean;
  place: ReturnType<typeof vi.fn>;
}[] = [];
vi.mock("../src/code-editor/color-picker", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../src/code-editor/color-picker")>();
  return {
    ...original,
    pickerAvailable: (kind: "theme" | "rgb") => pickers[kind],
    whenPickersDefined: () => {},
    openColorPicker: (options: any) => {
      const handle = {
        options,
        closed: false,
        close() {
          if (!handle.closed) {
            handle.closed = true;
            options.closed();
          }
        },
        closedBy: () => false,
        place: vi.fn(),
      };
      opened.push(handle);
      return handle;
    },
  };
});

// How many values the previews read of the walk: past the cap, none.
const walked = { count: 0 };
vi.mock("../src/code-editor/navigate", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../src/code-editor/navigate")>();
  return {
    ...original,
    *yamlValues(text: string) {
      for (const value of original.yamlValues(text)) {
        walked.count++;
        yield value;
      }
    },
  };
});

const SETS = new Set(["mdi", "hass", "spook", "my"]);

/** The previews of a text, as `what@where`. */
const previews = (text: string, sets: ReadonlySet<string> = SETS) =>
  findPreviews(text, sets).map((preview) =>
    preview.kind === "icon"
      ? `${preview.icon}@${preview.at}`
      : `${preview.color}@${preview.at}`,
  );

describe("findPreviews of some kinds", () => {
  const text = [
    "icon: mdi:fan",
    "color: '#ff9800'",
    "rgb_color: [255, 152, 0]",
    "name: spook:ghost",
  ].join("\n");
  const kindsOf = (kinds: ReadonlySet<"icon" | "color">) =>
    findPreviews(text, SETS, MAX_PREVIEWS, kinds).map(
      (preview) => preview.kind,
    );

  it("previews every kind by default", () => {
    expect(findPreviews(text, SETS).map((preview) => preview.kind)).toEqual([
      "icon",
      "color",
      "color",
      "icon",
    ]);
  });

  it("previews only the icons, or only the colours, rgb_color too", () => {
    expect(kindsOf(new Set(["icon"]))).toEqual(["icon", "icon"]);
    expect(kindsOf(new Set(["color"]))).toEqual(["color", "color"]);
    expect(kindsOf(new Set())).toEqual([]);
  });
});

describe("findPreviews for icons", () => {
  it("previews an icon of a known set, before it and its quote", () => {
    const text = [
      "icon: mdi:lightbulb",
      "icon_on: 'spook:ghost'",
      "entities:",
      "  - icon: my:sofa",
      "icons: [hass:home, mdi:fan]",
    ].join("\n");
    expect(previews(text)).toEqual([
      `mdi:lightbulb@${text.indexOf("mdi:lightbulb")}`,
      `spook:ghost@${text.indexOf("'spook:ghost'")}`,
      `my:sofa@${text.indexOf("my:sofa")}`,
      `hass:home@${text.indexOf("hass:home")}`,
      `mdi:fan@${text.indexOf("mdi:fan")}`,
    ]);
  });

  it("previews nothing of a set Home Assistant does not know", () => {
    expect(previews("icon: phu:sofa\nat: '07:30'\nurl: http:x")).toEqual([]);
    expect(previews("icon: phu:sofa", new Set([...SETS, "phu"]))).toEqual([
      "phu:sofa@6",
    ]);
  });

  it("previews no icon in a template, a comment, a key or a block of text", () => {
    const text = [
      "icon: \"{{ 'mdi:fan' if is_state('fan.a', 'on') else 'mdi:fan-off' }}\"",
      "# icon: mdi:fan",
      "mdi:fan: x",
      "description: |",
      "  mdi:fan",
      "icon: mdi:fan extra",
    ].join("\n");
    expect(previews(text)).toEqual([]);
  });
});

describe("findPreviews for a value over several lines", () => {
  it("previews nothing of a plain value that goes on below", () => {
    expect(previews("description: mdi:fan\n  is the icon to use")).toEqual([]);
    expect(previews("icons:\n  - mdi:fan\n    and more")).toEqual([]);
    expect(previews("color: red\n  and more")).toEqual([]);
    expect(previews("data:\n  color_name: tomato\n    and more")).toEqual([]);
  });

  it("previews nothing of a quoted value that goes on below", () => {
    expect(previews("icon: 'mdi:fan\n  more'")).toEqual([]);
    expect(previews('color: "#fff\n  "')).toEqual([]);
  });

  it("previews nothing of a flow list that goes on below", () => {
    expect(previews("icons: [mdi:fan,\n  mdi:home]")).toEqual([]);
    expect(previews("rgb_color: [1, 2,\n  3]")).toEqual([]);
    expect(previews("rgb_color: [1, 2, 3\n  ]")).toEqual([]);
    // Closed on its line by the look of it, but the `]` is in a string.
    expect(previews('icons: [mdi:fan, "x]\n  y"]')).toEqual([]);
  });

  it("previews a value with the next key or a blank line after it", () => {
    expect(previews("icon: mdi:fan\n\nname: x\n  # a comment")).toEqual([
      "mdi:fan@6",
    ]);
    expect(previews("- icon: mdi:fan\n  name: x")).toEqual(["mdi:fan@8"]);
  });
});

describe("findPreviews for colours", () => {
  it("previews a quoted hex colour under a key that takes a colour", () => {
    const text = ["color: '#ff9800'", 'icon_color: "#FFF"', "type: tile"].join(
      "\n",
    );
    expect(previews(text)).toEqual([
      `#ff9800@${text.indexOf("'#ff9800'")}`,
      `#FFF@${text.indexOf('"#FFF"')}`,
    ]);
  });

  it("previews no unquoted `#`: YAML reads a comment there", () => {
    expect(previews("color: #ff9800")).toEqual([]);
    expect(previews("color: [#ff9800]")).toEqual([]);
  });

  it("previews no hex colour under another key, or a wrong one", () => {
    expect(
      previews(
        [
          "name: '#123'",
          "rgb_color: '#ff0000'",
          "state_color: '#ff0000'",
          "color: '#ff00'",
          "color: '#ggg'",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("previews a colour of the theme as a dashboard draws it, then CSS", () => {
    const text = "color: deep-purple\ncolor: Tomato\ncolor: rebeccapurple";
    expect(previews(text)).toEqual([
      "var(--deep-purple-color)@7",
      `tomato@${text.indexOf("Tomato")}`,
      `rebeccapurple@${text.indexOf("rebeccapurple")}`,
    ]);
  });

  it("previews the `color_name` of a light by core's names", () => {
    const text = [
      "action: light.turn_on",
      "data:",
      "  color_name: Dark Sea Green",
      "  color_name: homeassistant",
      "  color_name: navyblue",
      "  color_name: rebeccapurple",
      "  color_name: deep-purple",
    ].join("\n");
    expect(previews(text)).toEqual([
      `darkseagreen@${text.indexOf("Dark Sea")}`,
      `#18bcf2@${text.indexOf("homeassistant")}`,
      `navy@${text.indexOf("navyblue")}`,
    ]);
  });

  it("previews no colour name under another key", () => {
    expect(
      previews("name: red\nstate: green\nicon_color: red\nhs_color: blue"),
    ).toEqual([]);
  });

  it("previews no colour in a template", () => {
    expect(
      previews(
        "color: \"{{ 'red' if x else '#fff' }}\"\nrgb_color: '{{ [1, 2, 3] }}'",
      ),
    ).toEqual([]);
  });
});

describe("findPreviews for `rgb_color`", () => {
  it("previews a flow list of three, the list whole", () => {
    const text = "data:\n  rgb_color: [255, 152, 0]\n";
    const [preview] = findPreviews(text, SETS) as Extract<
      Preview,
      { kind: "color" }
    >[];
    expect(preview).toEqual({
      kind: "color",
      at: text.indexOf("["),
      color: "rgb(255, 152, 0)",
      from: text.indexOf("["),
      to: text.indexOf("]") + 1,
      writing: "rgb",
      numbers: [
        { from: text.indexOf("255"), to: text.indexOf("255") + 3 },
        { from: text.indexOf("152"), to: text.indexOf("152") + 3 },
        { from: text.indexOf("0]"), to: text.indexOf("0]") + 1 },
      ],
    });
  });

  it("previews a block list of three, before its first number", () => {
    const text = [
      "- action: light.turn_on",
      "  data:",
      "    rgb_color:",
      "      - 0",
      "      - 128",
      "      - 255",
      "    brightness: 100",
    ].join("\n");
    expect(previews(text)).toEqual([`rgb(0, 128, 255)@${text.indexOf("0\n")}`]);
  });

  it("previews a block list right on the column of its key", () => {
    const text = "rgb_color:\n- 1\n- 2\n- 3\nbrightness: 5";
    expect(previews(text)).toEqual(["rgb(1, 2, 3)@13"]);
  });

  it("previews no list out of range, too short, too long or not numbers", () => {
    expect(
      previews(
        [
          "a:",
          "  rgb_color: [256, 0, 0]",
          "b:",
          "  rgb_color: [255, 0]",
          "c:",
          "  rgb_color: [1, 2, 3, 4]",
          "d:",
          "  rgb_color: ['1', 2, 3]",
          "e:",
          "  rgb_color: [010, 2, 3]",
          "f:",
          "  rgb_color: [-1, 2, 3]",
          "g:",
          "  rgb_color: [1.5, 2, 3]",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("previews no block list with an item the walk left out", () => {
    // A template first, a fourth number after a blank line, a template
    // last: three numbers seen, but the list is not three numbers.
    const templateFirst =
      "rgb_color:\n  - '{{ 1 }}'\n  - 1\n  - 2\n  - 3\nbrightness: 5";
    const fourthLater = "rgb_color:\n  - 1\n  - 2\n  - 3\n\n  - 4";
    const templateLast = "rgb_color:\n  - 1\n  - 2\n  - 3\n  - '{{ 4 }}'";
    expect(previews(templateFirst)).toEqual([]);
    expect(previews(fourthLater)).toEqual([]);
    expect(previews(templateLast)).toEqual([]);
  });

  it("previews two lists of the same key apart", () => {
    const text = [
      "- rgb_color:",
      "    - 1",
      "    - 2",
      "    - 3",
      "- rgb_color:",
      "    - 4",
      "    - 5",
      "    - 6",
      "- rgb_color: [7, 8, 9]",
    ].join("\n");
    expect(previews(text).map((one) => one.split("@")[0])).toEqual([
      "rgb(1, 2, 3)",
      "rgb(4, 5, 6)",
      "rgb(7, 8, 9)",
    ]);
  });
});

describe("findPreviews on a huge text", () => {
  it(`stops at ${MAX_PREVIEWS} previews, the first ones`, () => {
    const text = Array.from(
      { length: MAX_PREVIEWS + 100 },
      (_, n) =>
        `- icon: mdi:fan\n  color: red\n  rgb_color: [${n % 256}, 0, 0]`,
    ).join("\n");
    walked.count = 0;
    const found = findPreviews(text, SETS);
    expect(found).toHaveLength(MAX_PREVIEWS);
    expect(found[0].at).toBe(text.indexOf("mdi:fan"));
    // Five values an item, three previews: the first 167 items are read,
    // of the 600.
    expect(walked.count).toBeLessThan(MAX_PREVIEWS * 2);
  });

  it("stops in a long run of rgb_color lists too", () => {
    const text = Array.from(
      { length: MAX_PREVIEWS * 4 },
      (_, n) => `- rgb_color: [${n % 256}, 0, 0]`,
    ).join("\n");
    walked.count = 0;
    expect(findPreviews(text, SETS)).toHaveLength(MAX_PREVIEWS);
    // Three values a list: the walk ends a value or two past the last one
    // shown, not at the end of the 2,000 lists.
    expect(walked.count).toBeLessThan(MAX_PREVIEWS * 3 + 5);
  });
});

describe("knownIconSets", () => {
  afterEach(() => {
    delete (window as any).customIcons;
    delete (window as any).customIconsets;
  });

  it("knows Material Design Icons, and every set on the page", () => {
    (window as any).customIcons = { spook: {}, my: {} };
    (window as any).customIconsets = { phu: () => undefined };
    expect([...knownIconSets()].sort()).toEqual([
      "hademo",
      "hass",
      "hassio",
      "mdi",
      "my",
      "phu",
      "spook",
    ]);
  });
});

describe("installPreviews", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    drawn.length = 0;
    (window as any).customIcons = { spook: {} };
  });
  afterEach(() => {
    vi.useRealTimers();
    delete (window as any).customIcons;
  });

  const install = (text: string, on = true) => {
    let listener: ((update: unknown) => void) | undefined;
    const switchedOn = { on, kinds: ALL_PREVIEW_KINDS };
    const view = {
      dom: { isConnected: true },
      state: { doc: { toString: () => text } },
      dispatch: ({ effects }: any) => {
        listener = effects;
      },
    };
    const editor = { mode: "yaml" } as any;
    const refresh = installPreviews(
      editor,
      view,
      {},
      {
        kinds: () => (switchedOn.on ? switchedOn.kinds : new Set()),
        hass: () => undefined,
        strings: () => new Promise(() => {}),
        stringKey: (key) => key,
      },
    )!;
    const type = (next: string) => {
      text = next;
      listener?.({ docChanged: true });
    };
    return { refresh, type, switchedOn, editor };
  };

  it("draws at once, and again a moment after the text changes", () => {
    const { type } = install("icon: mdi:fan");
    expect(drawn).toEqual([[{ at: 6, icon: "mdi:fan" }]]);

    type("color: '#fff'");
    expect(drawn).toHaveLength(1);
    vi.advanceTimersByTime(300);
    expect(drawn[1]).toEqual([{ at: 7, color: "#fff", from: 8, to: 12 }]);
  });

  it("draws only the kinds switched on, and follows a flip", () => {
    const text = "icon: mdi:fan\ncolor: '#fff'";
    const { refresh, switchedOn } = install(text);
    expect(drawn[0]).toHaveLength(2);

    switchedOn.kinds = new Set(["color"]);
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn[1]).toEqual([{ at: 21, color: "#fff", from: 22, to: 26 }]);

    switchedOn.kinds = new Set(["icon"]);
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn[2]).toEqual([{ at: 6, icon: "mdi:fan" }]);
  });

  it("draws nothing anew when nothing it reads changed", () => {
    const { refresh } = install("icon: mdi:fan");
    refresh();
    vi.advanceTimersByTime(1000);
    refresh();
    vi.advanceTimersByTime(1000);
    expect(drawn).toHaveLength(1);
  });

  it("draws anew when a set of icons comes along", () => {
    const { refresh } = install("icon: phu:sofa");
    expect(drawn).toEqual([]);

    (window as any).customIcons.phu = {};
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn).toEqual([[{ at: 6, icon: "phu:sofa" }]]);
  });

  it("draws nothing in a template editor, nor in a read-only one", () => {
    const { refresh, editor } = install("icon: mdi:fan");

    editor.mode = "jinja2";
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn[1]).toEqual([]);

    editor.mode = "yaml";
    editor.readOnly = true;
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn).toHaveLength(2);

    editor.readOnly = false;
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn[2]).toEqual([{ at: 6, icon: "mdi:fan" }]);
  });

  it("takes the previews off when switched off, and back on", () => {
    const { refresh, switchedOn } = install("icon: mdi:fan");

    switchedOn.on = false;
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn[1]).toEqual([]);

    switchedOn.on = true;
    refresh();
    vi.advanceTimersByTime(300);
    expect(drawn[2]).toEqual([{ at: 6, icon: "mdi:fan" }]);
  });
});

describe("the widgets", () => {
  const kit = { WidgetType: class {} } as any;

  // Home Assistant's `ha-icon`, as far as Spook reads it: an `ha-svg-icon`
  // in its shadow root, with the path once the set handed it over. A name
  // the set does not have never gets one.
  const paths: Record<string, string> = { "mdi:fan": "M0 0h24v24H0z" };
  class FakeHaIcon extends HTMLElement {
    connectedCallback() {
      const root = this.attachShadow({ mode: "open" });
      const svgIcon = document.createElement("ha-svg-icon") as any;
      root.append(svgIcon);
      setTimeout(() => {
        svgIcon.path = paths[(this as any).icon];
      }, 120);
    }
  }
  if (!customElements.get("ha-icon")) {
    customElements.define("ha-icon", FakeHaIcon);
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  const place = (widget: any) => {
    const element = widget.toDOM() as HTMLElement;
    document.body.append(element);
    return element;
  };

  it("shows an icon once Home Assistant drew it", () => {
    const element = place(iconWidget(kit, "mdi:fan"));
    expect(element.querySelector("ha-icon")).not.toBeNull();
    expect("drawn" in element.dataset).toBe(false);

    vi.advanceTimersByTime(400);
    expect("drawn" in element.dataset).toBe(true);
  });

  it("never shows an icon Home Assistant draws nothing for", () => {
    const element = place(iconWidget(kit, "mdi:no-such-icon"));
    vi.advanceTimersByTime(60_000);
    expect("drawn" in element.dataset).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops looking once the editor took the icon off", () => {
    const element = place(iconWidget(kit, "mdi:no-such-icon"));
    vi.advanceTimersByTime(20);
    element.remove();
    // Past the one check after it, and the fake's own drawing.
    vi.advanceTimersByTime(200);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("tells widgets apart by what they show, and the swatch by its place", () => {
    const icon = iconWidget(kit, "mdi:fan") as any;
    expect(icon.eq(iconWidget(kit, "mdi:fan"))).toBe(true);
    expect(icon.eq(iconWidget(kit, "mdi:fan-off"))).toBe(false);
    const swatch = swatchWidget(kit, "#fff", 1, 5) as any;
    expect(swatch.eq(swatchWidget(kit, "#fff", 1, 5))).toBe(true);
    expect(swatch.eq(swatchWidget(kit, "#fff", 2, 6))).toBe(false);
    expect(swatch.eq(swatchWidget(kit, "#000", 1, 5))).toBe(false);
  });

  it("colours a swatch, and leaves its events to the editor", () => {
    const swatch = swatchWidget(kit, "rgb(255, 152, 0)", 1, 5) as any;
    const element = place(swatch);
    expect(element.style.backgroundColor).toBe("rgb(255, 152, 0)");
    expect(element.getAttribute("aria-hidden")).toBe("true");
    expect(swatch.ignoreEvent()).toBe(false);
    expect(element.getAttribute("role")).toBeNull();
  });

  it("makes a swatch with a picker a button, and opens it on a select", () => {
    const open = vi.fn();
    const swatch = swatchWidget(kit, "#fff", 1, 5, {
      label: "Pick a color",
      open,
    }) as any;
    const element = place(swatch);
    expect(swatch.ignoreEvent()).toBe(true);
    expect(element.getAttribute("role")).toBe("button");
    expect(element.getAttribute("aria-label")).toBe("Pick a color");
    expect(element.title).toBe("Pick a color");
    expect(element.getAttribute("aria-hidden")).toBeNull();

    // A press does not move the cursor of the editor.
    const press = new MouseEvent("mousedown", { cancelable: true });
    element.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    expect(open).not.toHaveBeenCalled();

    element.click();
    expect(open).toHaveBeenCalledWith(element, false);

    // From the keyboard: a stop of Tab, opened by Enter or Space.
    expect(element.tabIndex).toBe(0);
    open.mockClear();
    for (const key of ["Enter", " ", "a", "ArrowRight"]) {
      const keydown = new KeyboardEvent("keydown", { key, cancelable: true });
      element.dispatchEvent(keydown);
      expect(keydown.defaultPrevented).toBe(key === "Enter" || key === " ");
    }
    expect(open.mock.calls).toEqual([
      [element, true],
      [element, true],
    ]);

    // A swatch that turned into a button is drawn anew.
    expect(swatch.eq(swatchWidget(kit, "#fff", 1, 5))).toBe(false);
  });

  it("keeps the element of a swatch button for another colour, and its focus", () => {
    const first = vi.fn();
    const element = place(
      swatchWidget(kit, "#fff", 1, 5, { label: "Pick a color", open: first }),
    );
    element.focus();

    // Picked: the colour changed, and the drawing after it hands over new
    // buttons.
    const then = vi.fn();
    const picked = swatchWidget(kit, "rgb(0, 128, 128)", 1, 5, {
      label: "Kies een kleur",
      open: then,
    }) as any;
    expect(picked.updateDOM(element)).toBe(true);
    expect(element.style.backgroundColor).toBe("rgb(0, 128, 128)");
    expect(element.getAttribute("aria-label")).toBe("Kies een kleur");
    expect(element.title).toBe("Kies een kleur");
    expect(document.activeElement).toBe(element);

    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    element.click();
    expect(first).not.toHaveBeenCalled();
    expect(then.mock.calls).toEqual([
      [element, true],
      [element, false],
    ]);
  });

  it("draws a swatch anew when it turns into a button, or back", () => {
    const plain = place(swatchWidget(kit, "#fff", 1, 5));
    const button = place(
      swatchWidget(kit, "#fff", 1, 5, { label: "Pick a color", open: vi.fn() }),
    );
    expect(
      (
        swatchWidget(kit, "#000", 1, 5, {
          label: "Pick a color",
          open: vi.fn(),
        }) as any
      ).updateDOM(plain),
    ).toBe(false);
    expect((swatchWidget(kit, "#000", 1, 5) as any).updateDOM(button)).toBe(
      false,
    );
    expect((swatchWidget(kit, "#000", 1, 5) as any).updateDOM(plain)).toBe(
      true,
    );
    expect(plain.style.backgroundColor).toBe("#000");
  });
});

describe("how a colour is written", () => {
  const colorOf = (text: string) =>
    findPreviews(text, SETS).find(
      (preview): preview is Extract<Preview, { kind: "color" }> =>
        preview.kind === "color",
    )!;

  it("is a button for a colour of the theme, a quoted hex and rgb_color", () => {
    const writings = (text: string) =>
      findPreviews(text, SETS).map((preview) =>
        preview.kind === "color" ? preview.writing : "icon",
      );
    expect(writings("color: amber")).toEqual(["theme"]);
    expect(writings("color: '#7e57c2'")).toEqual(["hex"]);
    expect(writings('icon_color: "#ABC"')).toEqual(["hex"]);
    expect(writings("rgb_color: [1, 2, 3]")).toEqual(["rgb"]);
    expect(writings("rgb_color:\n  - 1\n  - 2\n  - 3")).toEqual(["rgb"]);
  });

  it("is no button for a name of CSS or of a light: no guessing a name", () => {
    const writings = (text: string) =>
      findPreviews(text, SETS).map((preview) =>
        preview.kind === "color" ? preview.writing : "icon",
      );
    expect(writings("color: rebeccapurple")).toEqual([undefined]);
    expect(writings("color: Red")).toEqual([undefined]);
    expect(writings("color_name: red")).toEqual([undefined]);
    // A name of core's own that shows as a hex: a hex written in its place
    // would be a comment to YAML.
    expect(writings("color_name: homeassistant")).toEqual([undefined]);
  });

  it("writes a colour of the theme by its name, and nothing else", () => {
    const text = "color: amber";
    const preview = colorOf(text);
    expect(colorText(text, preview, { name: "deep-purple" })).toBe(
      "deep-purple",
    );
    // What a person typed in the picker as a colour of its own.
    expect(colorText(text, preview, { name: "#ff0000" })).toBeUndefined();
    expect(colorText(text, preview, { name: "rebeccapurple" })).toBeUndefined();
    expect(colorText(text, preview, { rgb: [1, 2, 3] })).toBeUndefined();
  });

  it("writes hex in the case and the length it was written in", () => {
    expect(hexLike("#7e57c2", [255, 0, 170])).toBe("#ff00aa");
    expect(hexLike("#7E57C2", [255, 0, 170])).toBe("#FF00AA");
    expect(hexLike("#123456", [255, 0, 170])).toBe("#ff00aa");
    expect(hexLike("#7E57c2", [255, 0, 170])).toBe("#ff00aa");
    expect(hexLike("#abc", [0x11, 0x22, 0xff])).toBe("#12f");
    expect(hexLike("#ABC", [0x11, 0x22, 0xff])).toBe("#12F");
    expect(hexLike("#abc", [0x12, 0x22, 0xff])).toBe("#1222ff");
    expect(hexLike("#aabbcc", [0x11, 0x22, 0xff])).toBe("#1122ff");
  });

  it("writes hex inside its quotes, which stay as they are", () => {
    const text = 'color: "#ABC"';
    const preview = colorOf(text);
    expect(text.slice(preview.from, preview.to)).toBe("#ABC");
    expect(colorText(text, preview, { rgb: [0, 0, 0] })).toBe("#000");
    expect(colorText(text, preview, { name: "red" })).toBeUndefined();
    expect(colorText(text, preview, { rgb: [256, 0, 0] })).toBeUndefined();
    expect(colorText(text, preview, { rgb: [1.5, 0, 0] })).toBeUndefined();
  });

  it("writes a list on one line with the spaces it had", () => {
    const text = "rgb_color: [ 255,152 , 0 ]";
    const preview = colorOf(text);
    expect(rgbOf(text, preview)).toEqual([255, 152, 0]);
    expect(colorText(text, preview, { rgb: [1, 22, 133] })).toBe(
      "[ 1,22 , 133 ]",
    );
  });

  it("writes a list of three with its lines and indent", () => {
    const text = "data:\n  rgb_color:\n    - 255\n    - 152\n    - 0\n  x: 1";
    const preview = colorOf(text);
    expect(text.slice(preview.from, preview.to)).toBe(
      "255\n    - 152\n    - 0",
    );
    expect(colorText(text, preview, { rgb: [7, 8, 9] })).toBe(
      "7\n    - 8\n    - 9",
    );
  });

  it("reads the colour of a hex for the picker, short or long", () => {
    expect(rgbOf("color: '#7e57c2'", colorOf("color: '#7e57c2'"))).toEqual([
      0x7e, 0x57, 0xc2,
    ]);
    expect(rgbOf("color: '#F0a'", colorOf("color: '#F0a'"))).toEqual([
      255, 0, 170,
    ]);
  });
});

describe("the colour picker of a swatch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    drawn.length = 0;
    opened.length = 0;
    pickers.theme = true;
    pickers.rgb = true;
  });
  afterEach(() => {
    vi.useRealTimers();
    pickers.theme = false;
    pickers.rgb = false;
  });

  const TEXT = [
    "type: tile",
    "color: amber",
    "icon_color: '#7e57c2'",
    "badge:",
    "  color: rebeccapurple",
    "color_name: red",
    "flow:",
    "  rgb_color: [255, 152, 0]",
    "block:",
    "  rgb_color:",
    "    - 0",
    "    - 128",
    "    - 255",
  ].join("\n");

  const install = async (
    text: string,
    {
      strings = (() =>
        Promise.resolve(() => "Pick a color")) as () => Promise<unknown>,
    } = {},
  ) => {
    let listener: ((update: unknown) => void) | undefined;
    const writes: any[] = [];
    const editor = { mode: "yaml" } as any;
    const switchedOn = { on: true };
    const view = {
      dom: { isConnected: true, parentNode: document.body },
      state: {
        doc: { toString: () => text },
        selection: "the selection",
      },
      dispatch: (transaction: any) => {
        if (transaction.effects) {
          listener = transaction.effects;
        } else {
          writes.push(transaction);
        }
      },
      // The swatches here are found by their place.
      posAtDOM: (element: any) => element.at,
      coordsAtPos: () => ({ top: 0, bottom: 10, left: 0 }),
      // Measured right away: there is no layout here to wait for.
      requestMeasure: ({ read }: { read: () => void }) => read(),
    };
    const refresh = installPreviews(
      editor,
      view,
      {},
      {
        kinds: () => (switchedOn.on ? ALL_PREVIEW_KINDS : new Set()),
        hass: () => undefined,
        strings: strings as any,
        stringKey: (key) => key,
      },
    )!;
    // The strings come in, and the swatches turn into buttons.
    await Promise.resolve();
    await Promise.resolve();
    vi.advanceTimersByTime(300);

    const swatches = () =>
      (drawn[drawn.length - 1] as any[]).filter(
        (widget) => widget.color !== undefined,
      );
    const open = (at: number) => {
      const swatch = swatches().find((widget) => widget.at === at);
      swatch.button.open({ at }, false);
      return opened[opened.length - 1];
    };
    const type = (next: string, changes?: unknown) => {
      text = next;
      listener?.({
        docChanged: true,
        changes,
        state: {
          doc: {
            sliceString: (from: number, to: number) => next.slice(from, to),
          },
        },
      });
    };
    const resize = () => listener?.({ geometryChanged: true });
    return {
      swatches,
      open,
      type,
      resize,
      writes,
      editor,
      switchedOn,
      refresh,
      text: () => text,
    };
  };

  it("makes buttons only of the swatches a picker can write back", async () => {
    const { swatches } = await install(TEXT);
    expect(
      swatches().map((widget) => [
        TEXT.slice(widget.from, widget.to),
        widget.button?.label,
      ]),
    ).toEqual([
      ["amber", "Pick a color"],
      ["#7e57c2", "Pick a color"],
      ["rebeccapurple", undefined],
      ["red", undefined],
      ["[255, 152, 0]", "Pick a color"],
      ["0\n    - 128\n    - 255", "Pick a color"],
    ]);
  });

  it("makes no button without a picker of Home Assistant's on the page", async () => {
    pickers.theme = false;
    pickers.rgb = false;
    const { swatches, refresh } = await install(TEXT);
    expect(swatches().filter((widget) => widget.button)).toEqual([]);

    // The theme list comes along: the swatches it picks turn into buttons.
    pickers.theme = true;
    refresh();
    vi.advanceTimersByTime(300);
    expect(
      swatches()
        .filter((widget) => widget.button)
        .map((widget) => TEXT.slice(widget.from, widget.to)),
    ).toEqual(["amber"]);
  });

  it("makes no button before Spook's strings are in", async () => {
    const { swatches } = await install(TEXT, {
      strings: () => new Promise(() => {}),
    });
    expect(swatches().filter((widget) => widget.button)).toEqual([]);
  });

  it("asks for Spook's strings again a while after they failed", async () => {
    let fail = true;
    const asked = vi.fn(() =>
      fail
        ? Promise.reject(new Error("not yet"))
        : Promise.resolve(() => "Pick a color"),
    );
    const { swatches, refresh } = await install(TEXT, { strings: asked });
    expect(swatches().filter((widget) => widget.button)).toEqual([]);
    expect(asked).toHaveBeenCalledTimes(1);

    // Not on every refresh right after.
    refresh();
    expect(asked).toHaveBeenCalledTimes(1);

    fail = false;
    vi.advanceTimersByTime(10_000);
    refresh();
    expect(asked).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    await Promise.resolve();
    vi.advanceTimersByTime(300);
    expect(swatches().filter((widget) => widget.button)).toHaveLength(4);
  });

  it("writes a pick of the theme in place, as its own undo step", async () => {
    const { open, writes } = await install(TEXT);
    const at = TEXT.indexOf("amber");
    const picker = open(at);
    expect(picker.options.kind).toBe("theme");
    expect(picker.options.value).toBe("amber");

    picker.options.picked({ name: "teal" });
    expect(writes).toEqual([
      {
        changes: { from: at, to: at + 5, insert: "teal" },
        userEvent: "input.complete",
      },
      // Typing right after it starts an undo step of its own.
      { selection: "the selection", userEvent: "select" },
    ]);
  });

  it("opens the RGB picker on hex and rgb_color, and writes them back as written", async () => {
    const { open, writes } = await install(TEXT);

    const hexAt = TEXT.indexOf("#7e57c2");
    const hex = open(hexAt - 1);
    expect(hex.options.kind).toBe("rgb");
    expect(hex.options.value).toEqual([0x7e, 0x57, 0xc2]);
    hex.options.picked({ rgb: [255, 0, 170] });

    const blockAt = TEXT.indexOf("0\n    - 128");
    const block = open(blockAt);
    expect(block.options.value).toEqual([0, 128, 255]);
    block.options.picked({ rgb: [1, 2, 3] });

    expect(writes.flatMap(({ changes }) => changes ?? [])).toEqual([
      { from: hexAt, to: hexAt + 7, insert: "#ff00aa" },
      {
        from: blockAt,
        to: TEXT.length,
        insert: "1\n    - 2\n    - 3",
      },
    ]);
  });

  it("writes nothing when the colour changed since the picker opened", async () => {
    const { open, type, writes } = await install(TEXT);
    const at = TEXT.indexOf("amber");
    const picker = open(at);

    type(TEXT.replace("amber", "amberx"), { mapPos: (pos: number) => pos });
    picker.options.picked({ name: "teal" });
    expect(writes).toEqual([]);
  });

  it("writes nothing when another colour took its place", async () => {
    const { open, type, writes } = await install(TEXT);
    const picker = open(TEXT.indexOf("amber"));

    // A colour of the theme too, in the very same place.
    type(TEXT.replace("amber", "white"), { mapPos: (pos: number) => pos });
    picker.options.picked({ name: "teal" });
    expect(writes).toEqual([]);
  });

  it("writes nothing when the colour grew into another", async () => {
    const text = TEXT.replace("amber", "blue");
    const { open, type, writes } = await install(text);
    const picker = open(text.indexOf("blue"));

    // `blue` is still there, but as the start of `blue-grey`.
    type(text.replace("blue", "blue-grey"), { mapPos: (pos: number) => pos });
    picker.options.picked({ name: "teal" });
    expect(writes).toEqual([]);
  });

  it("writes nothing when the quotes around a hex went", async () => {
    const { open, type, writes } = await install(TEXT);
    const at = TEXT.indexOf("#7e57c2");
    const picker = open(at - 1);

    // The same text at the same place, but now YAML reads a comment.
    type(TEXT.replace("'#7e57c2'", " #7e57c2"), {
      mapPos: (pos: number) => pos,
    });
    picker.options.picked({ rgb: [0, 0, 0] });
    expect(writes).toEqual([]);
  });

  it("follows the colour when text before it changed", async () => {
    const { open, type, writes } = await install(TEXT);
    const at = TEXT.indexOf("amber");
    const picker = open(at);

    type(`# a comment\n${TEXT}`, { mapPos: (pos: number) => pos + 12 });
    picker.options.picked({ name: "teal" });
    expect(writes.flatMap(({ changes }) => changes ?? [])).toEqual([
      { from: at + 12, to: at + 17, insert: "teal" },
    ]);
  });

  it("goes along with its colour when a line above it came, or the editor changed size", async () => {
    const { open, type, resize } = await install(TEXT);
    const picker = open(TEXT.indexOf("amber"));

    type(`\n${TEXT}`, { mapPos: (pos: number) => pos + 1 });
    expect(picker.place).toHaveBeenCalledTimes(1);
    expect(picker.closed).toBe(false);

    resize();
    expect(picker.place).toHaveBeenCalledTimes(2);
  });

  it("closes the picker when its colour was edited or is gone", async () => {
    const { open, type } = await install(TEXT);
    const picker = open(TEXT.indexOf("amber"));

    type(TEXT.replace("amber", "white"), { mapPos: (pos: number) => pos });
    expect(picker.closed).toBe(true);
  });

  it("keeps the picker open for an edit that leaves its colour be", async () => {
    const { open, type } = await install(TEXT);
    const picker = open(TEXT.indexOf("amber"));

    type(TEXT.replace("type: tile", "type: tiles"), {
      mapPos: (pos: number) => pos + 1,
    });
    expect(picker.closed).toBe(false);
  });

  it("writes nothing when closed without a pick, or picked the same", async () => {
    const { open, writes } = await install(TEXT);
    const at = TEXT.indexOf("amber");
    open(at).close();
    open(at).options.picked({ name: "amber" });
    expect(writes).toEqual([]);
  });

  it("closes the picker when switched off, or the editor turns read-only", async () => {
    const { open, switchedOn, editor, refresh } = await install(TEXT);
    const first = open(TEXT.indexOf("amber"));
    switchedOn.on = false;
    refresh();
    vi.advanceTimersByTime(300);
    expect(first.closed).toBe(true);

    switchedOn.on = true;
    refresh();
    vi.advanceTimersByTime(300);
    const second = open(TEXT.indexOf("amber"));
    editor.readOnly = true;
    refresh();
    vi.advanceTimersByTime(300);
    expect(second.closed).toBe(true);
  });

  it("opens nothing for a swatch whose colour is gone", async () => {
    const { open, type } = await install(TEXT);
    type(TEXT.replace("color: amber", "color: {{ x }}"));
    const swatch = open(TEXT.indexOf("amber"));
    // Nothing new: the last one opened is from before, or none.
    expect(swatch).toBeUndefined();
  });
});
