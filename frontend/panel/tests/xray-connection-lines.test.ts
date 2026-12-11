/**
 * What the lines of Connections do with the focus when a live change takes
 * the picked line: its card goes, Let go with it, and the focus goes to the
 * picture instead of nowhere. And where a picked line's card floats on a
 * phone.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, ref } from "vue";
import { useConnectionLines } from "../src/composables/xray-connection-lines";
import {
  CARD_CLEARANCE,
  CARD_GAP,
  cardPlacement,
  type DrawnLine,
  type LineLook,
} from "../src/xray-connections-drawing";

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});
enableAutoUnmount(afterEach);

const lineOf = (key: string): DrawnLine<LineLook> => ({
  line: {
    key,
    protocol: "zigbee",
    strength: "strong",
    probably: false,
    throughHub: false,
    status: undefined,
  },
  d: "M0 0 L10 10",
  end: { x: 0, y: 0, angle: 0 },
});

const mountLines = () => {
  const drawn = ref([lineOf("one"), lineOf("two")]);
  const picture = ref<HTMLElement | null>(null);
  let lines!: ReturnType<typeof useConnectionLines<LineLook>>;
  const wrapper = mount(
    defineComponent({
      setup() {
        lines = useConnectionLines<LineLook>({
          picture: () => ({ lines: drawn.value, trunks: [] }),
          placeOf: () => 0,
          endsOf: () => [],
          sentences: (line) => ({ title: line.key, facts: [] }),
          pictureElement: () => picture.value,
          overTop: () => undefined,
          panBy: () => undefined,
          view: () => undefined,
          t: (key) => key,
        });
        return () =>
          h("div", { ref: picture, tabindex: -1, "data-picture": "" }, [
            lines.pickedNow.value
              ? h("button", { "data-let-go": "" }, "Let go")
              : null,
          ]);
      },
    }),
    { attachTo: document.body },
  );
  return { wrapper, drawn, lines };
};

describe("a picked line a live change takes", () => {
  it("puts the focus on the picture, not nowhere", async () => {
    const { wrapper, drawn, lines } = mountLines();
    lines.picked.value = { key: "one", index: 0, count: 1 };
    await wrapper.vm.$nextTick();
    const letGo = wrapper.find("[data-let-go]");
    (letGo.element as HTMLElement).focus();
    expect(document.activeElement).toBe(letGo.element);

    drawn.value = [lineOf("two")];
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    expect(wrapper.find("[data-let-go]").exists()).toBe(false);
    expect(lines.picked.value).toBeUndefined();
    expect(document.activeElement).toBe(wrapper.find("[data-picture]").element);
    // Back again, the line is not picked again on its own.
    drawn.value = [lineOf("one"), lineOf("two")];
    await wrapper.vm.$nextTick();
    expect(lines.pickedNow.value).toBeUndefined();
  });

  it("leaves a focus that is somewhere where it is", async () => {
    const { wrapper, drawn, lines } = mountLines();
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    lines.picked.value = { key: "one", index: 0, count: 1 };
    await wrapper.vm.$nextTick();
    elsewhere.focus();

    drawn.value = [lineOf("two")];
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    expect(document.activeElement).toBe(elsewhere);
  });

  it("puts the focus on the picture when Let go finds the line gone", async () => {
    const { wrapper, lines } = mountLines();
    lines.picked.value = { key: "one", index: 0, count: 1 };
    await wrapper.vm.$nextTick();

    // No hit to come back to: the lines are not drawn here.
    await lines.letGo();

    expect(document.activeElement).toBe(wrapper.find("[data-picture]").element);
  });
});

describe("a key with Alt, Control or Command on a line", () => {
  const press = (
    lines: ReturnType<typeof mountLines>["lines"],
    key: string,
    modifiers: KeyboardEventInit = {},
  ) => {
    const event = new KeyboardEvent("keydown", {
      key,
      cancelable: true,
      ...modifiers,
    });
    const stopped = vi.spyOn(event, "stopPropagation");
    lines.onLineKeydown(event, "one");
    return { prevented: event.defaultPrevented, stopped: stopped.mock.calls };
  };

  it.each([
    ["Alt", { altKey: true }],
    ["Control", { ctrlKey: true }],
    ["Command", { metaKey: true }],
  ])(
    "leaves the arrows, Home and End with %s to the browser",
    (_name, modifiers) => {
      const { lines } = mountLines();

      for (const key of [
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "Home",
        "End",
      ]) {
        expect(press(lines, key, modifiers), key).toEqual({
          prevented: false,
          stopped: [],
        });
      }
    },
  );

  it("leaves Enter with Control to the browser: no pick", async () => {
    const { wrapper, lines } = mountLines();

    expect(press(lines, "Enter", { ctrlKey: true }).prevented).toBe(false);
    await wrapper.vm.$nextTick();
    expect(lines.pickedNow.value).toBeUndefined();
  });

  it("still lets go on Escape with Control, as Escape does anywhere on the page", async () => {
    const { wrapper, lines } = mountLines();
    lines.picked.value = { key: "one", index: 0, count: 1 };
    await wrapper.vm.$nextTick();

    expect(press(lines, "Escape", { ctrlKey: true }).prevented).toBe(true);
    await wrapper.vm.$nextTick();
    expect(lines.pickedNow.value).toBeUndefined();
  });

  it("still walks on with Shift and an arrow", () => {
    const { lines } = mountLines();

    expect(press(lines, "ArrowRight", { shiftKey: true }).prevented).toBe(true);
  });
});

describe("the card of a line picked on a phone", () => {
  it("sits right under the bars, wherever the line is", () => {
    for (const ends of [[], [100, 900], [700, 760]]) {
      expect(cardPlacement({ barsBottom: 300, cardHeight: 80, ends }).top).toBe(
        300 + CARD_GAP,
      );
    }
  });

  it("moves the picture down until both ends are out from under it", () => {
    // The card runs from 308 to 388; the ends keep 24 from it.
    const clear = 300 + CARD_GAP + 80 + CARD_CLEARANCE;
    expect(
      cardPlacement({ barsBottom: 300, cardHeight: 80, ends: [350, 500] })
        .panDown,
    ).toBe(clear - 350);
    // An end under the bars, over the card, comes out too.
    expect(
      cardPlacement({ barsBottom: 300, cardHeight: 80, ends: [600, 120] })
        .panDown,
    ).toBe(clear - 120);
  });

  it("leaves the picture be when the ends are clear, and never moves it up", () => {
    expect(
      cardPlacement({ barsBottom: 300, cardHeight: 80, ends: [500, 700] })
        .panDown,
    ).toBe(0);
    expect(
      cardPlacement({ barsBottom: 300, cardHeight: 80, ends: [] }).panDown,
    ).toBe(0);
  });

  it("is the same rule on the whole home, a floor and a room", () => {
    // Both pages give the composable what is pinned over their picture,
    // and the card goes under its bars.
    const read = (path: string) =>
      readFileSync(join(import.meta.dirname, path), "utf8");
    expect(read("../src/components/xray/XrayConnections.vue")).toMatch(
      /overTop: \(\) =>\s*\(drawn\.value\?\.\$el[^)]*\)\?\.querySelector\(\s*"\[data-xray-over\]"/u,
    );
    expect(read("../src/components/xray/XrayFloor.vue")).toMatch(
      /overTop: \(\) => bar\.value,/u,
    );
  });
});

/**
 * A phone, as far as the lines see it: bars pinned at the top, the card's
 * place floating, the hit of a line bundled into a trunk to its hub, and
 * the trunk's. jsdom lays nothing out: the boxes and the paths are given.
 */
const mountPhone = (position = "absolute") => {
  const bundled = { ...lineOf("one"), trunk: "to the hub" };
  const trunks = [
    { key: "to the hub", protocol: "zigbee", lines: ["one"], d: "M0 0" },
  ];
  const panned: number[] = [];
  const bars = ref<HTMLElement | null>(null);
  let lines!: ReturnType<typeof useConnectionLines<LineLook>>;
  const wrapper = mount(
    defineComponent({
      setup() {
        lines = useConnectionLines<LineLook>({
          picture: () => ({ lines: [bundled, lineOf("two")], trunks }),
          placeOf: () => 0,
          endsOf: () => [],
          sentences: (line) => ({ title: line.key, facts: [] }),
          pictureElement: () => undefined,
          overTop: () => bars.value,
          panBy: (_dx, dy) => panned.push(dy),
          view: () => undefined,
          t: (key) => key,
        });
        return () =>
          h("div", [
            h("div", { ref: bars }, [h("div", { class: "xray-float" })]),
            h("div", { ref: lines.holdHits }, [
              h("svg", [
                h("path", { "data-xray-line-hit": "one" }),
                h("path", { "data-xray-line-hit": "two" }),
                h("path", { "data-xray-trunk-hit": "to the hub" }),
              ]),
            ]),
            h(
              "div",
              {
                ref: lines.holdPlace,
                style: `position: ${position}`,
                "data-place": "",
              },
              lines.carded.value
                ? [h("section", { "data-xray-line-card": "" })]
                : [],
            ),
          ]);
      },
    }),
    { attachTo: document.body },
  );
  Object.defineProperty(wrapper.find("[data-place]").element, "offsetParent", {
    get: () => document.body,
  });

  // The bars end at 100, the card is 80 high. Line one runs from 400 to
  // 500, where its trunk starts, and the trunk climbs to its hub at 50.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const box = (top: number, height: number) =>
        ({ top, bottom: top + height, height }) as DOMRect;
      if (this.classList.contains("xray-float")) return box(60, 40);
      if (this.hasAttribute("data-xray-line-card")) return box(108, 80);
      return box(0, 0);
    },
  );
  const downs: Record<string, [number, number]> = {
    one: [400, 500],
    two: [600, 700],
    "to the hub": [500, 50],
  };
  for (const path of wrapper.findAll("path")) {
    const element = path.element as SVGElement;
    const [from, to] =
      downs[element.dataset.xrayLineHit ?? element.dataset.xrayTrunkHit!]!;
    Object.assign(element, {
      getTotalLength: () => 10,
      getPointAtLength: (along: number) => ({ x: 0, y: along ? to : from }),
      getScreenCTM: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    });
  }
  return { wrapper, lines, panned };
};

const settle = async () => {
  for (let tick = 0; tick < 4; tick++) await nextTick();
};

describe("a line picked on one side of a phone's width", () => {
  // No width in pixels here: the card's own style says whether it floats,
  // at the width its CSS switches, whatever the browser's font size.
  const resize = () => window.dispatchEvent(new Event("resize"));
  afterEach(() => {
    Reflect.deleteProperty(document.body, "getBoundingClientRect");
  });

  it("puts its card under the bars once the window narrows to a phone", async () => {
    const { wrapper, lines } = mountPhone("static");
    lines.onLineKeydown(new KeyboardEvent("keydown", { key: "Enter" }), "two");
    await settle();
    expect(lines.cardTop.value).toBeUndefined();

    (wrapper.find("[data-place]").element as HTMLElement).style.position =
      "absolute";
    resize();
    await settle();

    expect(lines.cardTop.value).toBe(100 + CARD_GAP);
  });

  it("puts it back at its own place once the window widens again", async () => {
    const { wrapper, lines } = mountPhone();
    lines.onLineKeydown(new KeyboardEvent("keydown", { key: "Enter" }), "two");
    await settle();
    expect(lines.cardTop.value).toBe(100 + CARD_GAP);

    (wrapper.find("[data-place]").element as HTMLElement).style.position =
      "static";
    resize();
    await settle();

    expect(lines.cardTop.value).toBeUndefined();
  });

  it("keeps its card under the bars when the frame moves up, as a phone's browser bars go", async () => {
    const { lines } = mountPhone();
    lines.onLineKeydown(new KeyboardEvent("keydown", { key: "Enter" }), "two");
    await settle();
    expect(lines.cardTop.value).toBe(100 + CARD_GAP);

    // The window got lower: the picture shrinks, its frame is 100 higher.
    Object.defineProperty(document.body, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ top: -100, bottom: -100, height: 0 }) as DOMRect,
    });
    resize();
    await settle();

    expect(lines.cardTop.value).toBe(100 + CARD_GAP + 100);
  });
});

describe("a line picked with the keyboard on a phone", () => {
  it("puts its card under the bars, as a tap does", async () => {
    const { lines } = mountPhone();

    lines.onLineKeydown(new KeyboardEvent("keydown", { key: "Enter" }), "two");
    await settle();

    expect(lines.cardTop.value).toBe(100 + CARD_GAP);
  });

  it("moves the picture until the hub at the end of its trunk is clear too", async () => {
    const { lines, panned } = mountPhone();

    lines.onLineKeydown(new KeyboardEvent("keydown", { key: "Enter" }), "one");
    await settle();

    // Its own ends are clear of the card at 108 to 188; its hub, at 50, is not.
    expect(panned).toEqual([100 + CARD_GAP + 80 + CARD_CLEARANCE - 50]);
  });

  it("is the line the card says, not one the mouse still rests on", async () => {
    const { lines } = mountPhone();
    lines.point({ pointerType: "mouse" } as PointerEvent, ["two"]);
    expect(lines.carded.value?.line.key).toBe("two");

    lines.onLineKeydown(new KeyboardEvent("keydown", { key: "Enter" }), "one");
    await settle();

    expect(lines.carded.value?.line.key).toBe("one");
    expect(lines.said.value).toContain("one");
  });

  it("walks away from a line the mouse still rests on", () => {
    const { lines } = mountPhone();
    lines.point({ pointerType: "mouse" } as PointerEvent, ["two"]);

    lines.onLineKeydown(
      new KeyboardEvent("keydown", { key: "ArrowRight" }),
      "one",
    );

    expect(lines.pointedLines.value).toBeUndefined();
  });
});
