import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  findPreviews,
  iconWidget,
  installPreviews,
  knownIconSets,
  MAX_PREVIEWS,
  type Preview,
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
    const switchedOn = { on };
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
        on: () => switchedOn.on,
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
  });
});
