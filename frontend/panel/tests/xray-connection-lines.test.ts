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
import {
  HEADING_REST,
  useConnectionLines,
} from "../src/composables/xray-connection-lines";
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
/**
 * A mouse on its way from a line to the line's card, as far as the lines
 * see it: the card's place with the card in it, its box given, and the
 * picture's transform to pan or zoom. jsdom lays nothing out.
 */
const mountHeading = () => {
  const drawn = ref([lineOf("one"), lineOf("two")]);
  const transform = ref("translate(0px, 0px) scale(1)");
  /** The card under the picture, 400 wide, from 400 down to 480. */
  const card = { x: 0, y: 400, width: 400, height: 80 };
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return this.matches("[data-xray-line-card]")
        ? DOMRect.fromRect(card)
        : DOMRect.fromRect();
    },
  );
  let lines!: ReturnType<typeof useConnectionLines<LineLook>>;
  const wrapper = mount(
    defineComponent({
      setup() {
        lines = useConnectionLines<LineLook>({
          picture: () => ({ lines: drawn.value, trunks: [] }),
          placeOf: () => 0,
          endsOf: () => [],
          sentences: (line) => ({ title: line.key, facts: [] }),
          pictureElement: () => undefined,
          overTop: () => undefined,
          panBy: () => undefined,
          view: () => ({ transform: transform.value, gliding: false }),
          t: (key) => key,
        });
        return () =>
          h("div", { "data-picture": "", onClick: lines.onPictureClick }, [
            h("div", { ref: lines.holdPlace }, [
              lines.carded.value
                ? h("section", { "data-xray-line-card": "" })
                : null,
            ]),
          ]);
      },
    }),
    { attachTo: document.body },
  );

  // What the composable listens to on the window and the document, from
  // here on: the picture's own resize listener is there from the start.
  const listening = new Map<string, Set<unknown>>();
  for (const [name, target] of [
    ["window", window],
    ["document", document],
  ] as const) {
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    vi.spyOn(target, "addEventListener").mockImplementation((...args) => {
      const key = `${name} ${args[0]}`;
      listening.set(key, (listening.get(key) ?? new Set()).add(args[1]));
      add(...args);
    });
    vi.spyOn(target, "removeEventListener").mockImplementation((...args) => {
      listening.get(`${name} ${args[0]}`)?.delete(args[1]);
      remove(...args);
    });
  }
  /** The listeners added since mounting and not removed again. */
  const listeners = () =>
    [...listening]
      .filter(([, added]) => added.size > 0)
      .map(([key]) => key)
      .sort();

  const mouse = (x: number, y: number) =>
    ({ pointerType: "mouse", clientX: x, clientY: y }) as PointerEvent;
  /** Points at `one` at (200, 100), then leaves it there for its card. */
  const leaveOne = async () => {
    lines.point(mouse(200, 100), ["one"]);
    await nextTick();
    lines.point(mouse(200, 101), undefined);
  };
  const moveTo = (x: number, y: number) =>
    window.dispatchEvent(
      new MouseEvent("pointermove", { clientX: x, clientY: y }),
    );
  return {
    wrapper,
    drawn,
    transform,
    card,
    lines,
    listeners,
    mouse,
    leaveOne,
    moveTo,
  };
};

describe("a mouse on its way to a line's card", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the line's card on the way and on the card, crossing another line", async () => {
    const { lines, mouse, leaveOne, moveTo } = mountHeading();
    await leaveOne();
    expect(lines.carded.value?.line.key).toBe("one");

    lines.point(mouse(210, 250), ["two"]);
    moveTo(210, 250);
    expect(lines.carded.value?.line.key).toBe("one");
    lines.point(mouse(215, 260), undefined);
    moveTo(300, 450);
    expect(lines.carded.value?.line.key).toBe("one");
    // The one place that says what is previewed.
    expect(lines.pointedLines.value).toEqual(["one"]);
  });

  it("listens to nothing more before a mouse leaves a line, and to nothing after", async () => {
    const { lines, listeners, mouse, leaveOne, moveTo } = mountHeading();

    lines.point(mouse(200, 100), ["one"]);
    await nextTick();
    expect(listeners()).toEqual([]);

    lines.point(mouse(200, 101), undefined);
    expect(listeners()).toEqual([
      "document pointerout",
      "window keydown",
      "window pointermove",
      "window scroll",
    ]);

    // Off the way: the card goes, and so do the listeners.
    moveTo(900, 100);
    expect(lines.carded.value).toBeUndefined();
    expect(listeners()).toEqual([]);

    // The same after the pointer arrived on another line and left it.
    await leaveOne();
    lines.point(mouse(210, 250), ["two"]);
    moveTo(900, 250);
    expect(lines.carded.value?.line.key).toBe("two");
    expect(listeners()).toEqual([]);
  });

  it("lets what it rests on take over after HEADING_REST, never on the card", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { lines, listeners, mouse, leaveOne, moveTo } = mountHeading();

    // Resting on the card, over a line under it: the card stays.
    await leaveOne();
    lines.point(mouse(300, 450), ["two"]);
    moveTo(300, 450);
    vi.advanceTimersByTime(HEADING_REST * 3);
    expect(lines.carded.value?.line.key).toBe("one");

    // Resting on a line on the way: not before HEADING_REST, then that one.
    moveTo(210, 250);
    vi.advanceTimersByTime(HEADING_REST - 1);
    expect(lines.carded.value?.line.key).toBe("one");
    vi.advanceTimersByTime(1);
    expect(lines.carded.value?.line.key).toBe("two");
    expect(listeners()).toEqual([]);
  });

  it("holds nothing for a leave away from the card, a move at the same point after it", async () => {
    const { lines, listeners, mouse } = mountHeading();
    lines.point(mouse(200, 100), ["one"]);
    await nextTick();
    lines.trackOnLine(mouse(200, 100));

    // Up, away from the card under the picture: the leave and the move
    // after it share a point, the first one off the line.
    lines.point(mouse(200, 99), undefined);
    window.dispatchEvent(
      new MouseEvent("pointermove", { clientX: 200, clientY: 99 }),
    );

    expect(lines.carded.value).toBeUndefined();
    expect(listeners()).toEqual([]);
  });

  it("shows a line's card at once when the mouse slides sideways onto it", async () => {
    const { lines, mouse } = mountHeading();
    lines.point(mouse(200, 100), ["one"]);
    await nextTick();
    lines.trackOnLine(mouse(200, 100));

    lines.point(mouse(190, 100), undefined);
    lines.point(mouse(190, 100), ["two"]);
    await nextTick();

    expect(lines.carded.value?.line.key).toBe("two");
  });

  it("measures the card at every move: one that grew on the way holds more", async () => {
    const { lines, card, leaveOne, moveTo } = mountHeading();
    // Half as wide when the mouse leaves the line.
    card.width = 200;
    await leaveOne();

    // A live change widens it to 400 on the way.
    card.width = 400;
    moveTo(380, 390);
    expect(lines.carded.value?.line.key).toBe("one");

    // And one that shrank holds less.
    card.width = 200;
    moveTo(380, 390);
    expect(lines.carded.value).toBeUndefined();
  });

  it("holds nothing for a card with no size yet", async () => {
    const { lines, card, listeners, leaveOne } = mountHeading();
    card.width = 0;
    await leaveOne();

    expect(lines.pointedLines.value).toBeUndefined();
    expect(listeners()).toEqual([]);
  });

  // Every way the way to the card ends: what is previewed is what the path
  // says, and nothing listens anymore.
  it.each([
    [
      "the keyboard walks on",
      (lines: ReturnType<typeof mountHeading>["lines"]) =>
        lines.onLineKeydown(
          new KeyboardEvent("keydown", { key: "ArrowRight" }),
          "two",
        ),
    ],
    [
      "the keyboard picks",
      (lines: ReturnType<typeof mountHeading>["lines"]) =>
        lines.onLineKeydown(
          new KeyboardEvent("keydown", { key: "Enter" }),
          "two",
        ),
    ],
    [
      "the keyboard's focus on another line",
      (lines: ReturnType<typeof mountHeading>["lines"]) => {
        // jsdom shows any focus: as the keyboard's.
        const other = document.createElement("button");
        document.body.append(other);
        other.focus();
        lines.onLineFocus({ target: other } as unknown as FocusEvent, "two");
      },
    ],
    [
      "Escape",
      (lines: ReturnType<typeof mountHeading>["lines"]) => {
        expect(lines.escape()).toBe(true);
      },
    ],
    [
      "a click",
      () =>
        document
          .querySelector("[data-picture]")!
          .dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })),
    ],
  ])("ends on %s", async (_name, end) => {
    const { wrapper, lines, listeners, mouse, leaveOne } = mountHeading();
    await leaveOne();
    // A line crossed on the way never comes back after.
    lines.point(mouse(210, 250), ["two"]);

    end(lines);
    await wrapper.vm.$nextTick();

    expect(lines.pointedLines.value).toBeUndefined();
    expect(listeners()).toEqual([]);
  });

  it("ends on a tap, and a finger on the way changes nothing before it", async () => {
    const { wrapper, lines, listeners, leaveOne } = mountHeading();
    await leaveOne();
    const finger = { pointerType: "touch", clientX: 210, clientY: 250 };
    lines.point(finger as PointerEvent, ["two"]);
    expect(lines.pointedLines.value).toEqual(["one"]);

    // A tap is a click on the picture, from a finger.
    document
      .querySelector("[data-picture]")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    await wrapper.vm.$nextTick();

    expect(lines.pointedLines.value).toBeUndefined();
    expect(listeners()).toEqual([]);
  });

  it.each([
    ["a scroll", () => window.dispatchEvent(new Event("scroll"))],
    ["a resize", () => window.dispatchEvent(new Event("resize"))],
  ])("ends on %s: the page moved under the pointer", async (_name, end) => {
    const { lines, listeners, mouse, leaveOne } = mountHeading();
    await leaveOne();
    lines.point(mouse(210, 250), ["two"]);

    end();

    expect(lines.carded.value).toBeUndefined();
    expect(listeners()).toEqual([]);
  });

  it.each([
    ["a pan", "translate(-40px, 25px) scale(1)"],
    ["a zoom", "translate(0px, 0px) scale(1.5)"],
  ])("ends on %s: the picture moved under the pointer", async (_name, to) => {
    const { wrapper, lines, listeners, transform, mouse, leaveOne } =
      mountHeading();
    await leaveOne();
    lines.point(mouse(210, 250), ["two"]);

    transform.value = to;
    await wrapper.vm.$nextTick();

    expect(lines.carded.value).toBeUndefined();
    expect(listeners()).toEqual([]);
  });

  it("ends when a live redraw takes the line it heads for", async () => {
    const { wrapper, drawn, lines, listeners, leaveOne } = mountHeading();
    await leaveOne();

    drawn.value = [lineOf("two")];
    await wrapper.vm.$nextTick();

    expect(lines.pointedLines.value).toBeUndefined();
    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(false);
    expect(listeners()).toEqual([]);
    // Back again, it is not previewed again on its own.
    drawn.value = [lineOf("one"), lineOf("two")];
    await wrapper.vm.$nextTick();
    expect(lines.carded.value).toBeUndefined();
  });

  it("ends when the card unmounts: the legend takes its place", async () => {
    const { wrapper, lines, listeners, leaveOne } = mountHeading();
    await leaveOne();

    lines.legendOpen.value = true;
    await wrapper.vm.$nextTick();

    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(false);
    expect(lines.pointedLines.value).toBeUndefined();
    expect(listeners()).toEqual([]);
  });

  it("ends on any key, not only Escape: Tab between the toolbar's controls", async () => {
    const { lines, listeners, leaveOne } = mountHeading();
    await leaveOne();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));

    expect(lines.carded.value).toBeUndefined();
    expect(lines.pointedLines.value).toBeUndefined();
    expect(listeners()).toEqual([]);
  });

  it("leaves Escape to the page, which lets go of the card and nothing else", async () => {
    const { lines, leaveOne } = mountHeading();
    await leaveOne();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(lines.carded.value?.line.key).toBe("one");
    expect(lines.escape()).toBe(true);
    expect(lines.carded.value).toBeUndefined();
  });

  it("ends when the card's place goes, as List takes the picture's", async () => {
    const { lines, listeners, leaveOne } = mountHeading();
    await leaveOne();

    lines.holdPlace(null);

    expect(lines.pointedLines.value).toBeUndefined();
    expect(listeners()).toEqual([]);
  });

  it("ends when the pointer leaves the page", async () => {
    const { lines, listeners, mouse, leaveOne } = mountHeading();
    await leaveOne();
    lines.point(mouse(210, 250), ["two"]);

    // Out of one element into another of the page: still on its way.
    document.body.dispatchEvent(
      new MouseEvent("pointerout", {
        bubbles: true,
        relatedTarget: document.querySelector("[data-picture]"),
      }),
    );
    expect(lines.carded.value?.line.key).toBe("one");

    // Out of the page, or the panel's frame: to nothing here.
    document.body.dispatchEvent(
      new MouseEvent("pointerout", { bubbles: true, relatedTarget: null }),
    );

    expect(lines.carded.value).toBeUndefined();
    expect(listeners()).toEqual([]);
  });

  it("does not hold a card for a line left straight out of the page", async () => {
    const { lines, listeners, mouse } = mountHeading();
    lines.point(mouse(200, 100), ["one"]);
    await nextTick();

    // The page's own leave comes first, then the line's: to nothing here.
    lines.point(
      { ...mouse(200, 101), relatedTarget: null } as PointerEvent,
      undefined,
    );

    expect(lines.carded.value).toBeUndefined();
    expect(listeners()).toEqual([]);
  });

  it("ends when the page goes", async () => {
    const { wrapper, listeners, leaveOne } = mountHeading();
    await leaveOne();

    wrapper.unmount();

    expect(listeners().filter((name) => !name.endsWith("resize"))).toEqual([]);
  });
});
