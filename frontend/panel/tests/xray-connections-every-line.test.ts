/**
 * Every line of the whole home, on the biggest home of the backend's
 * cases: 203 lines over seven networks and a hub, lines to a hub that
 * bundle into trunks between rooms, and what a network says of them.
 *
 * What is drawn weak is what is counted weak, the way the backend's
 * `_weak_agrees` holds its answer to it, and the weak links of a network
 * show exactly those. A line is walked with the keyboard, picked with a
 * tap, and said in words in the place of the legend.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { XrayConnections } from "@spook/shared/websocket/xray-connections";
import {
  enableAutoUnmount,
  flushPromises,
  type VueWrapper,
} from "@vue/test-utils";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { readHome, type DrawnArea } from "../src/xray";
import { isWeak } from "../src/xray-connections";
import { connectionsFromAnswer } from "../src/xray-connections-answer";
import { nextPick, strokesOf } from "../src/xray-connections-drawing";
import {
  connectionSizes,
  placeConnections,
} from "../src/xray-connections-layout";
import { lineSentences } from "../src/xray-connections-words";
import { layoutLook } from "../src/xray-look-layout";
import { homeAssistant, mountPanel } from "./home-assistant";
import { loadCases } from "./connections-cases";

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  // A stub of a test that failed half way goes too.
  Reflect.deleteProperty(document, "elementsFromPoint");
});
enableAutoUnmount(afterEach);

const CASES = loadCases();

/** The home case with the most lines: the big home of `xray_big_home.py`. */
const [bigKey, big] = Object.entries(CASES.cases)
  .filter(([, each]) => each.scope.kind === "home" && each.answer !== null)
  .sort(
    ([, one], [, other]) =>
      other.answer!.lines.length - one.answer!.lines.length,
  )[0]!;
const answer = big.answer as XrayConnections;

const bigHome = () => {
  const fake = homeAssistant();
  fake.state.xray = structuredClone(CASES.overviews[big.overview]!);
  fake.state.xrayLinks = structuredClone(CASES.links[big.links]!);
  return fake;
};

const open = (query = "") =>
  mountPanel(
    bigHome().hass,
    `/xray?view=picture&lens=connections${query}`,
  ).then(({ wrapper }) => wrapper);

const strokes = (wrapper: VueWrapper) =>
  wrapper.findAll("[data-xray-lines] [data-xray-stroke]");

/** The strokes of a device's own part, by line: never a trunk. */
const ownStrokes = (wrapper: VueWrapper) =>
  strokes(wrapper).filter(
    (stroke) => stroke.attributes("data-xray-line") !== undefined,
  );

const strengthOf = (stroke: ReturnType<typeof strokes>[number]) =>
  stroke.find("path.xray-backbone").attributes("data-strength");

const hits = (wrapper: VueWrapper) =>
  wrapper.findAll("[data-xray-hits] [data-xray-line-hit]");

/** A device the answer has a line from. */
const starts = new Set(
  answer.lines.flatMap((line) =>
    line.from.kind === "device" ? [line.from.id] : [],
  ),
);

/**
 * The devices weak on a network the way the backend counts them, that
 * have a line of their own on it to draw it on. A try on a network the
 * device draws no line on is weak with nothing to draw: meant, as the
 * backend's `_weak_agrees` says.
 */
const countedWeakWithALine = (protocol?: string) => {
  const drawnOver = new Map<string, Set<string>>();
  for (const line of answer.lines) {
    if (line.from.kind === "device") {
      const over = drawnOver.get(line.from.id) ?? new Set<string>();
      over.add(line.protocol);
      drawnOver.set(line.from.id, over);
    }
  }
  const elsewhere = new Set(
    answer.weak
      .filter(
        (way) =>
          way.kind === "tried" && !drawnOver.get(way.device)?.has(way.protocol),
      )
      .map((way) => way.device),
  );
  return new Set(
    answer.devices
      .filter(
        (device) =>
          isWeak(device.strength ?? undefined) &&
          starts.has(device.id) &&
          !elsewhere.has(device.id) &&
          (protocol === undefined || device.way === protocol),
      )
      .map((device) => device.id),
  );
};

describe("every line of the big home", () => {
  it("is the big home", () => {
    expect(bigKey).toBeDefined();
    expect(answer.lines.length).toBeGreaterThanOrEqual(200);
  });

  it("draws every line once, and one place to hit it", async () => {
    const wrapper = await open();

    // By key: each line of the answer, none twice and none of another.
    const keys = answer.lines.map((line) => line.key).sort();
    expect(
      ownStrokes(wrapper)
        .map((stroke) => stroke.attributes("data-xray-line"))
        .sort(),
    ).toEqual(keys);
    expect(
      hits(wrapper)
        .map((hit) => hit.attributes("data-xray-line-hit"))
        .sort(),
    ).toEqual(keys);
  });

  it("draws weak exactly the devices it counts weak", async () => {
    const wrapper = await open();

    const drawnWeak = new Set(
      ownStrokes(wrapper)
        .filter((stroke) => isWeak(strengthOf(stroke) as never))
        .map((stroke) => stroke.attributes("data-from")!),
    );
    expect([...drawnWeak].sort()).toEqual([...countedWeakWithALine()].sort());
    // Every network counts what it draws weak, by the way of the device.
    for (const network of answer.networks) {
      const counted = answer.devices.filter(
        (device) =>
          device.way === network.protocol &&
          isWeak(device.strength ?? undefined),
      ).length;
      expect(network.weak, network.protocol).toBe(counted);
    }
  });

  it.each(
    answer.networks
      .filter(
        (network) =>
          network.weak > 0 &&
          answer.weak.some((way) => way.protocol === network.protocol),
      )
      .map((network) => network.protocol),
  )(
    "shows exactly what is drawn weak in the weak links of %s",
    async (protocol) => {
      const wrapper = await open(`&network=${protocol}&weak=1`);

      const forward = ownStrokes(wrapper).filter(
        (stroke) =>
          stroke.attributes("data-stepped-back") === undefined &&
          stroke.attributes("data-weak-rest") === undefined,
      );
      for (const stroke of forward) {
        expect(stroke.attributes("data-way")).toBe(protocol);
        expect(isWeak(strengthOf(stroke) as never)).toBe(true);
      }
      const drawnWeak = answer.lines.filter(
        (line) =>
          line.protocol === protocol && isWeak(line.strength ?? undefined),
      );
      expect(forward.length).toBe(drawnWeak.length);
      // The count the side says is the number of weak lines drawn.
      const side = wrapper.find(`[data-xray-weak-of="${protocol}"]`);
      expect(side.text()).toContain(`"count":${forward.length}`);
      expect(side.findAll("[data-xray-weak-row]").length).toBe(forward.length);
      expect(
        new Set(forward.map((stroke) => stroke.attributes("data-from"))),
      ).toEqual(countedWeakWithALine(protocol));
    },
  );

  it("puts what a network says of a line to a hub on that line, never on a trunk", async () => {
    const wrapper = await open();

    const said = answer.lines.filter(
      (line) => line.status !== null && line.status !== "reached",
    );
    const marks = wrapper.findAll("[data-xray-status]");
    expect(marks.length).toBe(said.length);
    const trunks = new Set(
      strokes(wrapper)
        .map((stroke) => stroke.attributes("data-xray-trunk"))
        .filter(Boolean),
    );
    expect(trunks.size).toBeGreaterThan(0);
    for (const mark of marks) {
      const key = mark.attributes("data-xray-status")!;
      expect(trunks.has(key)).toBe(false);
      expect(
        ownStrokes(wrapper).some(
          (stroke) => stroke.attributes("data-xray-line") === key,
        ),
      ).toBe(true);
    }
    // Never a dash for it: a status is a shape at the device end.
    for (const stroke of ownStrokes(wrapper)) {
      const line = answer.lines.find(
        (each) => each.key === stroke.attributes("data-xray-line"),
      )!;
      if (line.status !== null && line.strength === null) {
        expect(
          stroke.find("path.xray-backbone").attributes("stroke-dasharray"),
        ).toBeUndefined();
      }
    }
  });

  it("pulls every line of a trunk forward when the trunk is pointed at", async () => {
    const wrapper = await open();

    // A trunk of more than one line, and all its lines, by the layout of
    // the home itself: never by what the page pulled forward.
    const overview = CASES.overviews[big.overview]!;
    const home = readHome(overview);
    const connections = connectionsFromAnswer(answer, home, overview);
    const laidOut = placeConnections(
      layoutLook(
        home,
        connectionSizes(connections, home.noRoom),
        1100,
        (area: DrawnArea) => area.devices.length > 0,
      ),
      connections,
      home.noRoom,
      { under: true },
    );
    const shared = laidOut.trunks.find((each) => each.lines.length > 1)!;
    const trunk = wrapper.find(
      `[data-xray-hits] [data-xray-trunk-hit="${shared.key}"]`,
    );
    const key = trunk.attributes("data-xray-trunk-hit")!;
    await trunk.trigger("pointerenter");

    const forward = ownStrokes(wrapper)
      .filter((stroke) => stroke.attributes("data-forward") !== undefined)
      .map((stroke) => stroke.attributes("data-xray-line"))
      .sort();
    expect(forward).toEqual([...shared.lines].sort());
    const drawnTrunk = strokes(wrapper).find(
      (stroke) => stroke.attributes("data-xray-trunk") === key,
    )!;
    expect(drawnTrunk.attributes("data-stepped-back")).toBeUndefined();
    // The rest steps back, the trunk and its lines do not.
    const back = strokes(wrapper).filter(
      (stroke) => stroke.attributes("data-stepped-back") !== undefined,
    );
    expect(back.length).toBeGreaterThan(0);
    for (const stroke of back) {
      expect(forward).not.toContain(stroke.attributes("data-xray-line"));
    }
  });
});

describe("a finger on the big home", () => {
  it("pulls nothing forward on its own: a finger does not hover", async () => {
    const wrapper = await open();
    const forward = () =>
      strokes(wrapper).filter(
        (stroke) => stroke.attributes("data-forward") !== undefined,
      );

    const hit = hits(wrapper)[0]!;
    await hit.trigger("pointerenter", { pointerType: "touch" });
    expect(forward()).toEqual([]);
    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(false);

    await hit.trigger("pointerenter", { pointerType: "mouse" });
    expect(forward().length).toBe(1);
    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(true);
  });
});

describe("the picture of the big home", () => {
  it.each([390, 1100, 1440])(
    "lays out every line in a blink, %s wide",
    (width) => {
      const overview = CASES.overviews[big.overview]!;
      const home = readHome(overview);
      const started = performance.now();

      const connections = connectionsFromAnswer(answer, home, overview);
      const layout = layoutLook(
        home,
        connectionSizes(connections, home.noRoom),
        width,
        (area: DrawnArea) => area.devices.length > 0,
      );
      const picture = placeConnections(layout, connections, home.noRoom, {
        under: true,
      });
      const strokes = strokesOf(picture);

      // A ceiling, not a benchmark: it takes a few milliseconds, the
      // first time some 15. Well over it, something went quadratic.
      expect(performance.now() - started).toBeLessThan(500);
      expect(picture.lines.length).toBe(answer.lines.length);
      expect(strokes.length).toBe(picture.lines.length + picture.trunks.length);
    },
  );
});

describe("a line of the big home, under a pointer", () => {
  it("stacks the hits the way the lines are drawn", async () => {
    const wrapper = await open();
    const drawn = strokes(wrapper).map(
      (stroke) =>
        stroke.attributes("data-xray-line") ??
        `trunk:${stroke.attributes("data-xray-trunk")}`,
    );
    const hit = wrapper
      .findAll("[data-xray-hits] path")
      .map(
        (each) =>
          each.attributes("data-xray-line-hit") ??
          `trunk:${each.attributes("data-xray-trunk-hit")}`,
      );

    // Where two lines cross, the one a pointer finds is the one on top.
    expect(hit).toEqual(drawn);
    // Not the order the keyboard walks: that one is its own.
    expect(
      hits(wrapper).map((each) => Number(each.attributes("data-xray-walk"))),
    ).not.toEqual([...answer.lines.keys()]);
  });
});

describe("a line of the big home, by keyboard", () => {
  it("has one tab stop for every line, and the arrows go from line to line", async () => {
    const wrapper = await open();
    const stops = () =>
      hits(wrapper).filter((hit) => hit.attributes("tabindex") === "0");

    expect(stops().length).toBe(1);
    const first = stops()[0]!;
    expect(first.attributes("data-xray-walk")).toBe("0");
    expect(first.attributes("aria-label")).toBeTruthy();

    (first.element as SVGElement).focus();
    await first.trigger("keydown", { key: "ArrowRight" });
    await wrapper.vm.$nextTick();
    expect(document.activeElement?.getAttribute("data-xray-walk")).toBe("1");
    expect(stops().length).toBe(1);

    await wrapper
      .find("[data-xray-line-hit][data-xray-walk='1']")
      .trigger("keydown", { key: "End" });
    await wrapper.vm.$nextTick();
    expect(document.activeElement?.getAttribute("data-xray-walk")).toBe(
      String(answer.lines.length - 1),
    );

    await wrapper
      .find(`[data-xray-line-hit][data-xray-walk='${answer.lines.length - 1}']`)
      .trigger("keydown", { key: "Home" });
    await wrapper.vm.$nextTick();
    expect(document.activeElement?.getAttribute("data-xray-walk")).toBe("0");
  });

  it("picks a line on Enter, says it in the place of the legend, and lets go", async () => {
    const wrapper = await open();
    const first = wrapper.find("[data-xray-line-hit][data-xray-walk='0']");
    const place = wrapper.find("[data-xray-legend-place]");

    (first.element as SVGElement).focus();
    await first.trigger("focus");
    await first.trigger("keydown", { key: "Enter" });

    expect(first.attributes("aria-pressed")).toBe("true");
    const card = place.find("[data-xray-line-card]");
    expect(card.exists()).toBe(true);
    // The legend keeps its place, so the frame keeps its height.
    const legend = place.find("[data-xray-legend]");
    expect(legend.classes()).toContain("invisible");
    expect(legend.attributes("aria-hidden")).toBe("true");
    expect(card.classes()).toEqual(
      expect.arrayContaining(["col-start-1", "row-start-1"]),
    );
    expect(legend.classes()).toEqual(
      expect.arrayContaining(["col-start-1", "row-start-1"]),
    );

    await first.trigger("blur");
    await first.trigger("keydown", { key: "Enter" });
    expect(first.attributes("aria-pressed")).toBe("false");
    expect(place.find("[data-xray-line-card]").exists()).toBe(false);
    expect(place.find("[data-xray-legend]").classes()).not.toContain(
      "invisible",
    );
  });

  it("lets go of a picked line on Escape, before anything else", async () => {
    const wrapper = await open();
    const first = wrapper.find("[data-xray-line-hit][data-xray-walk='0']");
    await first.trigger("keydown", { key: "Enter" });
    expect(first.attributes("aria-pressed")).toBe("true");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await wrapper.vm.$nextTick();

    expect(first.attributes("aria-pressed")).toBe("false");
  });

  it("keeps the weak links on the first Escape, and leaves them on the next", async () => {
    const protocol = answer.networks.find(
      (network) =>
        network.weak > 0 &&
        answer.weak.some((way) => way.protocol === network.protocol),
    )!.protocol;
    const weakLine = answer.lines.find(
      (line) =>
        line.protocol === protocol && isWeak(line.strength ?? undefined),
    )!;
    const wrapper = await open(`&network=${protocol}&weak=1`);
    const hit = wrapper.find(`[data-xray-line-hit='${weakLine.key}']`);
    await hit.trigger("keydown", { key: "Enter" });
    expect(hit.attributes("aria-pressed")).toBe("true");
    const escape = async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await flushPromises();
    };

    await escape();
    expect(hit.attributes("aria-pressed")).toBe("false");
    expect(wrapper.find(`[data-xray-weak-of="${protocol}"]`).exists()).toBe(
      true,
    );

    await escape();
    expect(wrapper.find("[data-xray-weak-of]").exists()).toBe(false);
  });
});

describe("a line of the big home, by tap", () => {
  it("goes on to the next line under the finger, and lets go after the last", () => {
    expect(nextPick(["a", "b"], undefined)).toEqual({
      key: "a",
      index: 0,
      count: 2,
    });
    expect(nextPick(["a", "b"], "a")?.key).toBe("b");
    expect(nextPick(["a", "b"], "b")).toBeUndefined();
    // A picked line no longer under the finger: start over here.
    expect(nextPick(["a", "b"], "c")?.key).toBe("a");
    expect(nextPick([], undefined)).toBeUndefined();
  });

  it("picks the line under a tap, then the next, then lets go", async () => {
    const wrapper = await open();
    const under = hits(wrapper)
      .slice(0, 2)
      .map((hit) => hit.element);
    const pointAt = vi.fn<(x: number, y: number) => Element[]>(() => under);
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: pointAt,
    });
    const picture = wrapper.find(".xray-canvas");
    const pressed = () =>
      hits(wrapper)
        .filter((hit) => hit.attributes("aria-pressed") === "true")
        .map((hit) => hit.attributes("data-xray-line-hit"));
    const [one, other] = under.map((hit) =>
      hit.getAttribute("data-xray-line-hit"),
    );

    await picture.trigger("click");
    expect(pressed()).toEqual([one]);
    expect(wrapper.find("[data-xray-line-card]").text()).toContain("1");

    await picture.trigger("click");
    expect(pressed()).toEqual([other]);

    await picture.trigger("click");
    expect(pressed()).toEqual([]);

    // A tap on empty canvas lets go too.
    await picture.trigger("click");
    expect(pressed()).toEqual([one]);
    pointAt.mockReturnValue([]);
    await picture.trigger("click");
    expect(pressed()).toEqual([]);

    Reflect.deleteProperty(document, "elementsFromPoint");
  });
});

describe("a picked line of the big home, easy to find", () => {
  /** The one way line to a hub: short, a tube of dots, an arrow at its end. */
  const oneWay = answer.lines.find(
    (line) => line.known_from === "through_hub" && line.status === "one_way",
  )!;

  const pick = async (wrapper: VueWrapper, key: string) => {
    const hit = hits(wrapper).find(
      (each) => each.attributes("data-xray-line-hit") === key,
    )!;
    await hit.trigger("keydown", { key: "Enter" });
    return hit;
  };

  it("draws it again over all, heavier, in its own look, with its trunk", async () => {
    const wrapper = await open();
    expect(wrapper.find("[data-xray-emphasis]").exists()).toBe(false);

    await pick(wrapper, oneWay.key);

    const emphasis = wrapper.find("[data-xray-emphasis]");
    expect(emphasis.attributes("data-xray-emphasis")).toBe(oneWay.key);
    const line = emphasis.find("path.xray-backbone");
    // Still a tube of dots, only heavier.
    expect(line.attributes("data-tube")).toBeDefined();
    expect(line.attributes("data-strength")).toBe("weak");
    expect(line.attributes("stroke-dasharray")).toBe("4 6");
    expect(Number(line.attributes("stroke-width"))).toBeGreaterThan(4.5);
    expect(line.attributes("mask")).toContain("emphasis");
    expect(emphasis.find(".xray-emphasis-halo").exists()).toBe(true);
    // Over every line, under what its network says of it.
    const drawn = wrapper.find("[data-xray-lines]").element;
    const order = [...drawn.children].map(
      (child) =>
        (child.hasAttribute("data-xray-emphasis") && "emphasis") ||
        (child.hasAttribute("data-xray-band") && "band") ||
        (child.classList.contains("xray-status") && "status") ||
        "other",
    );
    expect(order.lastIndexOf("band")).toBeLessThan(order.indexOf("emphasis"));
    expect(order.indexOf("emphasis")).toBeLessThan(order.indexOf("status"));
    // Both its ends ringed.
    for (const end of [oneWay.from, oneWay.to]) {
      const id = (end as { id: string }).id;
      const icon = wrapper
        .findAll("[data-xray-icon]")
        .find((each) => each.attributes("data-xray-icon") === id)!;
      expect(icon.attributes("data-end")).toBeDefined();
    }
  });

  it("shows the line's own look on its card, not a bar", async () => {
    const wrapper = await open();
    await pick(wrapper, oneWay.key);

    const swatch = wrapper.find(
      "[data-xray-line-card] [data-xray-line-sample]",
    );
    const line = swatch.find("path.xray-backbone");
    expect(line.attributes("data-tube")).toBeDefined();
    expect(line.attributes("data-strength")).toBe("weak");
    expect(line.attributes("stroke-dasharray")).toBe("4 6");
    expect(swatch.find(".xray-status").attributes("data-status")).toBe(
      "one_way",
    );
  });

  it("says how strong in a sentence of its own, for every kind of line", async () => {
    const wrapper = await open();
    // One line of each: by cable, and each strength, none read too.
    const kinds = new Map<string, string>();
    for (const line of answer.lines) {
      const kind =
        line.protocol === "wired" ? "wired" : (line.strength ?? "unknown");
      if (!kinds.has(kind)) {
        kinds.set(kind, line.key);
      }
    }
    expect([...kinds.keys()].sort()).toEqual(
      ["medium", "none", "strong", "unknown", "weak", "wired"].sort(),
    );
    for (const [kind, key] of kinds) {
      const hit = hits(wrapper).find(
        (each) => each.attributes("data-xray-line-hit") === key,
      )!;
      (hit.element as SVGElement).focus();
      await wrapper.vm.$nextTick();
      const words = wrapper.find("[data-xray-line-card]").text();

      // Its none are Z-Wave nodes a message was tried to: they failed.
      expect(words, kind).toContain(
        kind === "wired"
          ? "xray.connections.line.by_cable"
          : `xray.connections.line.strength.${kind === "none" ? "failed" : kind}>`,
      );
      // A label like Weak never goes in the middle of a sentence.
      expect(words, kind).not.toContain("focus.route.strength");
      (hit.element as SVGElement).blur();
    }
  });
});

describe("the legend of the big home, on a phone", () => {
  it("waits behind a button with a name, a finger's size, that says it is open", async () => {
    const wrapper = await open();
    const button = wrapper.find("[data-xray-legend-open]");
    const legend = wrapper.find("[data-xray-legend]");

    expect(button.attributes("aria-label")).toContain(
      "xray.connections.legend.label",
    );
    // 44 pixels: size-11 is 2.75rem.
    expect(button.classes()).toContain("size-11");
    expect(button.attributes("aria-controls")).toBe(legend.attributes("id"));
    expect(button.attributes("aria-expanded")).toBe("false");
    expect(legend.classes()).toContain("max-sm:hidden");

    await button.trigger("click");
    expect(button.attributes("aria-expanded")).toBe("true");
    expect(legend.classes()).not.toContain("max-sm:hidden");

    // A second tap closes it.
    await button.trigger("click");
    expect(button.attributes("aria-expanded")).toBe("false");
    expect(legend.classes()).toContain("max-sm:hidden");

    // And so does Escape.
    await button.trigger("click");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await wrapper.vm.$nextTick();
    expect(button.attributes("aria-expanded")).toBe("false");
    expect(legend.classes()).toContain("max-sm:hidden");
  });

  it("shows when opened with a line picked, and lets go of the line", async () => {
    const wrapper = await open();
    const hit = hits(wrapper)[0]!;
    await hit.trigger("keydown", { key: "Enter" });
    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(true);

    const button = wrapper.find("[data-xray-legend-open]");
    await button.trigger("click");
    const legend = wrapper.find("[data-xray-legend]");

    expect(button.attributes("aria-expanded")).toBe("true");
    expect(legend.classes()).not.toContain("invisible");
    expect(legend.attributes("aria-hidden")).toBeUndefined();
    expect(hit.attributes("aria-pressed")).toBe("false");
  });

  it("closes when a line is picked, and opens again in one tap", async () => {
    const wrapper = await open();
    const button = wrapper.find("[data-xray-legend-open]");
    await button.trigger("click");
    expect(button.attributes("aria-expanded")).toBe("true");

    // The card takes the legend's place: the button says it is closed.
    const hit = hits(wrapper)[0]!;
    await hit.trigger("keydown", { key: "Enter" });
    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(true);
    expect(button.attributes("aria-expanded")).toBe("false");

    await button.trigger("click");
    expect(button.attributes("aria-expanded")).toBe("true");
    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(false);
    expect(hit.attributes("aria-pressed")).toBe("false");
  });

  it("is just the legend again past a phone's width", async () => {
    let phone = true;
    // Live, like a browser's: it answers for the width of now.
    const media = vi.spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        ({
          get matches() {
            return query.includes("40rem")
              ? phone
              : query.includes("max-width");
          },
        }) as MediaQueryList,
    );
    try {
      const wrapper = await open();
      const button = wrapper.find("[data-xray-legend-open]");
      await button.trigger("click");
      expect(button.attributes("aria-expanded")).toBe("true");

      // Wider: the button is gone, and a line pointed at gets its card.
      phone = false;
      window.dispatchEvent(new Event("resize"));
      await wrapper.vm.$nextTick();
      expect(button.attributes("aria-expanded")).toBe("false");
      await hits(wrapper)[0]!.trigger("pointerenter", { pointerType: "mouse" });
      expect(wrapper.find("[data-xray-line-card]").exists()).toBe(true);
    } finally {
      media.mockRestore();
    }
  });

  it("stays open when a line is only pointed at", async () => {
    const wrapper = await open();
    const button = wrapper.find("[data-xray-legend-open]");
    await button.trigger("click");

    // A mouse over a line previews it, but does not pick it.
    const hit = hits(wrapper)[0]!;
    await hit.trigger("pointerenter", { pointerType: "mouse" });
    const legend = wrapper.find("[data-xray-legend]");

    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(false);
    expect(button.attributes("aria-expanded")).toBe("true");
    expect(legend.classes()).not.toContain("invisible");
    expect(legend.attributes("aria-hidden")).toBeUndefined();
    // Still found in the picture: in front, with its halo.
    const key = hit.attributes("data-xray-line-hit");
    expect(
      wrapper.find("[data-xray-emphasis]").attributes("data-xray-emphasis"),
    ).toBe(key);

    // The same for the keyboard's focus on another line.
    await hit.trigger("pointerleave", { pointerType: "mouse" });
    const other = hits(wrapper)[1]!;
    (other.element as SVGElement).focus();
    await other.trigger("focus");
    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(false);
    expect(button.attributes("aria-expanded")).toBe("true");
    expect(
      wrapper.find("[data-xray-emphasis]").attributes("data-xray-emphasis"),
    ).toBe(other.attributes("data-xray-line-hit"));
  });
});

describe("a picked line of the big home, said and let go", () => {
  const said = (wrapper: VueWrapper) =>
    wrapper.find("[data-xray-line-said]").text();
  const hitOf = (wrapper: VueWrapper, key: string) =>
    hits(wrapper).find(
      (each) => each.attributes("data-xray-line-hit") === key,
    )!;
  /** The words of the card, or of a line's own label: title and facts. */
  const words = (text: string | undefined) => text?.replace(/\s+/gu, "");
  const cardOf = (wrapper: VueWrapper) =>
    words(wrapper.find("[data-xray-line-card]").text());
  /** Two lines that say different things. */
  const twoLines = (wrapper: VueWrapper) => {
    const [one, ...rest] = hits(wrapper);
    const other = rest.find(
      (each) => each.attributes("aria-label") !== one!.attributes("aria-label"),
    )!;
    return [one!, other] as const;
  };

  it("is said in a live region that is always there", async () => {
    const wrapper = await open();
    const region = wrapper.find("[data-xray-line-said]");

    expect(region.exists()).toBe(true);
    expect(region.attributes("aria-live")).toBe("polite");
    expect(region.text()).toBe("");
    // The card itself is no live region: it comes and goes with its words.
    const first = hits(wrapper)[0]!;
    await first.trigger("keydown", { key: "Enter" });
    expect(
      wrapper.find("[data-xray-line-card]").attributes("aria-live"),
    ).toBeUndefined();
  });

  it("says a line picked by keyboard, and nothing once let go", async () => {
    const wrapper = await open();
    const first = hits(wrapper)[0]!;
    (first.element as SVGElement).focus();
    // With the focus only, the card shows, and nothing is said yet.
    expect(said(wrapper)).toBe("");

    await first.trigger("keydown", { key: "Enter" });

    const card = wrapper.find("[data-xray-line-card]").text();
    expect(said(wrapper)).not.toBe("");
    expect(card).toContain(said(wrapper).split(" ")[0]);
    expect(said(wrapper)).toContain("xray.connections.line.title");

    await first.trigger("keydown", { key: "Enter" });
    expect(said(wrapper)).toBe("");
  });

  it("says a line picked with a tap or a mouse, never one only pointed at", async () => {
    const wrapper = await open();
    const hit = hits(wrapper)[0]!;

    // Pointed at with a mouse: the card shows, nothing is said.
    await hit.trigger("pointerenter", { pointerType: "mouse" });
    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(true);
    expect(said(wrapper)).toBe("");
    await hit.trigger("pointerleave", { pointerType: "mouse" });

    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: () => [hit.element],
    });
    await wrapper.find(".xray-canvas").trigger("click");
    await wrapper.vm.$nextTick();

    expect(hit.attributes("aria-pressed")).toBe("true");
    expect(said(wrapper)).toContain("xray.connections.line.title");
    // The focus goes with the pick, so a let go has a place to come back to.
    expect(document.activeElement).toBe(hit.element);

    Reflect.deleteProperty(document, "elementsFromPoint");
  });

  it("says the line a mouse picks, not the one it pointed at before", async () => {
    const wrapper = await open();
    const [pointed, picked] = hits(wrapper);
    await pointed!.trigger("pointerenter", { pointerType: "mouse" });

    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: () => [picked!.element],
    });
    await wrapper.find(".xray-canvas").trigger("click", { detail: 1 });
    await wrapper.vm.$nextTick();

    expect(picked!.attributes("aria-pressed")).toBe("true");
    expect(cardOf(wrapper)).toBe(words(picked!.attributes("aria-label")));
    Reflect.deleteProperty(document, "elementsFromPoint");
  });

  it("picks the line a click without a pointer is sent to, like a screen reader's", async () => {
    const wrapper = await open();
    const [elsewhere, sentTo] = hits(wrapper);
    // Under the default spot of a click without a pointer: another line.
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: () => [elsewhere!.element],
    });

    await sentTo!.trigger("click", { detail: 0 });
    await wrapper.vm.$nextTick();
    expect(sentTo!.attributes("aria-pressed")).toBe("true");
    expect(elsewhere!.attributes("aria-pressed")).toBe("false");

    // Again: let go, as Enter does.
    await sentTo!.trigger("click", { detail: 0 });
    expect(sentTo!.attributes("aria-pressed")).toBe("false");
    Reflect.deleteProperty(document, "elementsFromPoint");
  });

  it("gives the legend back on Escape after a mouse pointed at a line", async () => {
    const wrapper = await open();
    const hit = hits(wrapper)[0]!;
    await hit.trigger("pointerenter", { pointerType: "mouse" });
    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await wrapper.vm.$nextTick();

    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-legend]").exists()).toBe(true);

    // The same from a line with the focus, whose Escape goes no further.
    await hit.trigger("pointerenter", { pointerType: "mouse" });
    await hits(wrapper)[1]!.trigger("keydown", { key: "Escape" });
    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(false);
  });

  it("shows the line the keyboard went to, not one the mouse rests on", async () => {
    const wrapper = await open();
    const [pointed, focused] = twoLines(wrapper);
    await pointed.trigger("pointerenter", { pointerType: "mouse" });

    (focused.element as SVGElement).focus();
    await wrapper.vm.$nextTick();

    expect(cardOf(wrapper)).toBe(words(focused.attributes("aria-label")));
    // A mouse that moves on points again.
    await pointed.trigger("pointerenter", { pointerType: "mouse" });
    expect(cardOf(wrapper)).toBe(words(pointed.attributes("aria-label")));
  });

  it("keeps the line with the focus in view while the mouse points at another", async () => {
    const wrapper = await open();
    // A line with a mark of what its network says, to see that stay too.
    const focusedKey = wrapper
      .find("[data-xray-status]")
      .attributes("data-xray-status")!;
    const focused = hitOf(wrapper, focusedKey);
    const pointed = hits(wrapper).find(
      (each) => each.attributes("data-xray-line-hit") !== focusedKey,
    )!;

    (focused.element as SVGElement).focus();
    await wrapper.vm.$nextTick();
    await pointed.trigger("pointerenter", { pointerType: "mouse" });

    // The mouse pulls its own line forward, as it does.
    expect(
      wrapper.find("[data-xray-emphasis]").attributes("data-xray-emphasis"),
    ).toBe(pointed.attributes("data-xray-line-hit"));
    expect(document.activeElement).toBe(focused.element);
    // The line with the focus, and its mark, do not step back.
    const stroke = ownStrokes(wrapper).find(
      (each) => each.attributes("data-xray-line") === focusedKey,
    )!;
    expect(stroke.attributes("data-stepped-back")).toBeUndefined();
    const status = wrapper
      .findAll("[data-xray-status]")
      .find((each) => each.attributes("data-xray-status") === focusedKey)!;
    expect(status.attributes("opacity")).toBeUndefined();
  });

  it("says the picked line once, whatever the mouse points at", async () => {
    const wrapper = await open();
    const [picked, pointed] = twoLines(wrapper);
    await picked.trigger("keydown", { key: "Enter" });
    const once = said(wrapper);
    expect(once).not.toBe("");

    await pointed.trigger("pointerenter", { pointerType: "mouse" });
    expect(said(wrapper)).toBe(once);
    await pointed.trigger("pointerleave", { pointerType: "mouse" });
    expect(said(wrapper)).toBe(once);
  });

  it("offers Let go only on the card of the line picked", async () => {
    const wrapper = await open();
    const first = wrapper.find("[data-xray-line-hit][data-xray-walk='0']");
    (first.element as SVGElement).focus();
    await first.trigger("keydown", { key: "Enter" });
    expect(wrapper.find("[data-xray-let-go]").exists()).toBe(true);

    // The focus moves on, the card with it: that line is not picked.
    await first.trigger("keydown", { key: "ArrowRight" });
    await wrapper.vm.$nextTick();
    const second = wrapper.find("[data-xray-line-hit][data-xray-walk='1']");
    expect(document.activeElement).toBe(second.element);
    expect(first.attributes("aria-pressed")).toBe("true");
    expect(wrapper.find("[data-xray-line-card]").text()).toContain(
      second.attributes("aria-label")!.split(".")[0]!,
    );
    expect(wrapper.find("[data-xray-let-go]").exists()).toBe(false);
  });

  it("puts the focus back on the line on Let go", async () => {
    const wrapper = await open();
    const key = hits(wrapper)[3]!.attributes("data-xray-line-hit")!;
    await hitOf(wrapper, key).trigger("keydown", { key: "Enter" });

    const letGo = wrapper.find("[data-xray-let-go]");
    (letGo.element as HTMLElement).focus();
    await letGo.trigger("click");
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    expect(hitOf(wrapper, key).attributes("aria-pressed")).toBe("false");
    expect(wrapper.find("[data-xray-let-go]").exists()).toBe(false);
    expect(document.activeElement).toBe(hitOf(wrapper, key).element);
    // It is the tab stop again, so Tab comes back to it.
    expect(hitOf(wrapper, key).attributes("tabindex")).toBe("0");
  });

  it("puts the focus back on the line on Escape", async () => {
    const wrapper = await open();
    const key = hits(wrapper)[5]!.attributes("data-xray-line-hit")!;
    await hitOf(wrapper, key).trigger("keydown", { key: "Enter" });
    (wrapper.find("[data-xray-let-go]").element as HTMLElement).focus();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    expect(hitOf(wrapper, key).attributes("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(hitOf(wrapper, key).element);
  });

  // jsdom matches `:focus-visible` on any `.focus()`, a tap's too: the ring
  // after a tap versus after Tab is checked in the live browser script.
  it("shows the focus a tap gives only through :focus-visible", () => {
    const sheet = readFileSync(
      join(import.meta.dirname, "../src/assets/xray.css"),
      "utf8",
    );
    const rest = /\.xray-line-hit\s*\{([^}]*)\}/u.exec(sheet)?.[1] ?? "";
    expect(rest).toMatch(/outline:\s*none/u);
    expect(sheet).toMatch(/\.xray-line-hit:focus-visible\s*\{[^}]*stroke:/u);
    expect(sheet).not.toMatch(/\.xray-line-hit:focus(?!-visible)/u);
  });
});

describe("what I cannot see, on the big home", () => {
  it("has no note left for what a line now says itself", async () => {
    const overview = CASES.overviews[big.overview]!;
    const connections = connectionsFromAnswer(
      answer,
      readHome(overview),
      overview,
    );
    // The big home has all three: a hub that keeps its own network, a
    // bridge that only says whether it reaches a device, and io-homecontrol.
    expect(connections.hidden.length).toBeGreaterThan(0);
    expect(connections.reachOnly.length).toBeGreaterThan(0);
    expect(
      answer.lines.some((line) => line.protocol === "io_homecontrol"),
    ).toBe(true);

    const wrapper = await open();
    const notes = wrapper
      .findAll("[data-xray-unseen]")
      .map((note) => note.attributes("data-xray-unseen")!);
    expect(
      notes.filter(
        (note) =>
          note.startsWith("hub:") ||
          note.startsWith("reach_only:") ||
          note.includes("io_homecontrol"),
      ),
    ).toEqual([]);
    const said = wrapper.text();
    for (const gone of ["hub", "reach_only", "io_homecontrol"]) {
      expect(said).not.toContain(`xray.connections.side.${gone}`);
    }

    // The words that said there was no line are gone from the source.
    const strings = JSON.parse(
      readFileSync(
        join(
          import.meta.dirname,
          "../../../custom_components/spook/translations/en.json",
        ),
        "utf8",
      ),
    );
    const side = strings.config_panel.xray.connections.side;
    for (const gone of ["hub_text", "reach_only_text", "io_homecontrol"]) {
      expect(side, gone).not.toHaveProperty(gone);
    }
  });

  it("keeps them beside the list, which draws no line to say it", async () => {
    const overview = CASES.overviews[big.overview]!;
    const connections = connectionsFromAnswer(
      answer,
      readHome(overview),
      overview,
    );
    const { wrapper } = await mountPanel(
      bigHome().hass,
      "/xray?view=list&lens=connections",
    );
    const note = (key: string) => wrapper.find(`[data-xray-unseen='${key}']`);

    for (const hub of connections.hidden) {
      expect(note(`hub:${hub.id}`).text()).toContain(
        `xray.connections.side.hub_text_list {"count":${hub.devices}}`,
      );
    }
    for (const bridge of connections.reachOnly) {
      expect(note(`reach_only:${bridge.entry_id}`).text()).toContain(
        "xray.connections.side.reach_only_text_list",
      );
    }
    const io = note("no_routes:io_homecontrol");
    expect(io.text()).toContain("xray.connections.side.no_routes ");
    expect(io.text()).toContain("xray.connections.side.io_homecontrol_text");
    // Never that a network has no line: the picture draws them.
    const said = wrapper.find("[data-xray-connections-side]").text();
    expect(said).not.toMatch(/side\.no_routes_text(_ask)?[ >]/u);
    expect(said).not.toContain("xray.connections.side.bluetooth>");
  });
});

describe("a network that only says how well, on a floor or in a room", () => {
  // Bluetooth downstairs, io-homecontrol on the big home's floor: their
  // lines are drawn there, so the side never says there are none.
  const drawnThere = Object.values(CASES.cases).flatMap((each) => {
    if (each.scope.kind === "home" || each.answer === null) {
      return [];
    }
    const drawn = new Set(each.answer.lines.map((line) => line.protocol));
    return each.answer.networks
      .filter(
        (network) =>
          network.devices > 0 &&
          !network.routes &&
          network.heard &&
          drawn.has(network.protocol),
      )
      .map((network) => ({ each, protocol: network.protocol }));
  });

  it("says it with the lines drawn, as the whole home does", async () => {
    expect(new Set(drawnThere.map(({ protocol }) => protocol))).toEqual(
      new Set(["bluetooth", "io_homecontrol"]),
    );
    for (const { each, protocol } of drawnThere) {
      const fake = homeAssistant();
      fake.state.xray = structuredClone(CASES.overviews[each.overview]!);
      fake.state.xrayLinks = structuredClone(CASES.links[each.links]!);
      const page = each.scope.kind === "floor" ? "floor" : "area";
      const { wrapper } = await mountPanel(
        fake.hass,
        `/xray/${page}/${each.scope.id}?view=picture&lens=connections`,
      );

      expect(
        wrapper.find(`[data-xray-unseen='no_routes:${protocol}']`).exists(),
        `${each.scope.id} ${protocol}`,
      ).toBe(false);
      wrapper.unmount();
    }
  });
});

describe("a line of the big home, the same on a floor and in a room", () => {
  const FLOOR = "/xray/floor/floor_0";
  const ROOMS = ["/xray/area/room_0_0", "/xray/area/room_0_1"];

  const openAt = (path: string) =>
    mountPanel(bigHome().hass, `${path}?view=picture&lens=connections`).then(
      ({ wrapper }) => wrapper,
    );

  /** How a line looks, and what its card says, picked. */
  const lookOf = async (wrapper: VueWrapper, key: string) => {
    const stroke = wrapper
      .findAll("[data-xray-lines] [data-xray-stroke]")
      .find((each) => each.attributes("data-xray-line") === key)!;
    const line = stroke.find("path.xray-backbone");
    const status = wrapper
      .findAll("[data-xray-lines] [data-xray-status]")
      .find((each) => each.attributes("data-xray-status") === key);
    const look = {
      way: stroke.attributes("data-way"),
      tube: line.attributes("data-tube") !== undefined,
      masked: line.attributes("mask") !== undefined,
      strength: line.attributes("data-strength"),
      width: line.attributes("stroke-width"),
      dash: line.attributes("stroke-dasharray"),
      status: status?.find("path").attributes("d"),
    };

    const hit = wrapper
      .findAll("[data-xray-hits] [data-xray-line-hit]")
      .find((each) => each.attributes("data-xray-line-hit") === key)!;
    await hit.trigger("keydown", { key: "Enter" });
    const emphasis = wrapper.find("[data-xray-emphasis] path.xray-backbone");
    const card = wrapper.find("[data-xray-line-card]");

    return {
      ...look,
      picked: {
        width: emphasis.attributes("stroke-width"),
        dash: emphasis.attributes("stroke-dasharray"),
        halo: wrapper.find("[data-xray-emphasis] .xray-emphasis-halo").exists(),
        card: card.find("[data-xray-line-card-facts]").text(),
        sample: card.find("[data-xray-line-sample]").html(),
        letGo: card.find("[data-xray-let-go]").exists(),
      },
      legend: wrapper
        .findAll("[data-xray-legend] [data-xray-legend-line]")
        .map((each) => each.attributes("data-xray-legend-line")),
      legendButton: wrapper.find("[data-xray-legend-open]").exists(),
    };
  };

  /** The keys of the lines a view can be picked by. */
  const keysAt = async (path: string) => {
    const wrapper = await openAt(path);
    const keys = new Set(
      wrapper
        .findAll("[data-xray-hits] [data-xray-line-hit]")
        .map((hit) => hit.attributes("data-xray-line-hit")!),
    );
    wrapper.unmount();
    return keys;
  };

  /**
   * A line to a hub with what its network says of it, one without, and a
   * device's own line, each with a room it is drawn in whole. A line out
   * of the room ends elsewhere there, and is another line.
   */
  const shared = async () => {
    const floor = await keysAt(FLOOR);
    const inRooms = [];
    for (const room of ROOMS) {
      const keys = await keysAt(room);
      inRooms.push(
        ...answer.lines
          .filter((line) => keys.has(line.key) && floor.has(line.key))
          .map((line) => ({ line, room })),
      );
    }
    return [
      inRooms.find(
        ({ line }) => line.known_from === "through_hub" && line.status,
      ),
      inRooms.find(
        ({ line }) => line.known_from === "through_hub" && !line.status,
      ),
      inRooms.find(({ line }) => line.known_from !== "through_hub"),
    ].filter((each) => each !== undefined);
  };

  it.each([FLOOR, ROOMS[1]!])(
    "keeps the legend under the picture on %s: no card under it at rest",
    async (path) => {
      const wrapper = await openAt(path);
      const frame = wrapper.find("[data-xray-floor-frame]");
      const picture = wrapper.find("[data-xray-floor] .xray-see-through");

      // The frame comes after the picture, in its column, in the flow: the
      // picture ends where the legend starts, and what it clips is not
      // under it. jsdom lays nothing out: the classes say it.
      expect(picture.element.nextElementSibling).toBe(frame.element);
      expect(picture.element.parentElement!.className).toMatch(/\bflex-col\b/u);
      expect(
        frame.classes().filter((name) => /absolute|fixed/u.test(name)),
      ).toEqual([]);
      const place = wrapper.find("[data-xray-legend-place]");
      expect(
        place
          .classes()
          .filter((name) => /absolute|fixed|bottom-full/u.test(name))
          .every((name) => name.startsWith("max-sm:")),
      ).toBe(true);
      wrapper.unmount();
    },
  );

  // The big home, mounted once per view and once per line in each: over
  // five seconds on a CI runner, the default limit.
  it("draws, picks and says it the same, with the same legend", async () => {
    const lines = await shared();
    expect(lines.length).toBe(3);

    for (const { line, room } of lines) {
      const looks = [];
      for (const path of ["/xray", FLOOR, room]) {
        const wrapper = await openAt(path);
        looks.push([path, await lookOf(wrapper, line.key)] as const);
        wrapper.unmount();
      }
      const [[, home], ...rest] = looks;
      expect(home.width, line.key).toBeDefined();
      expect(home.tube, line.key).toBe(line.known_from === "through_hub");
      expect(home.status !== undefined, line.key).toBe(Boolean(line.status));
      expect(home.picked.card, line.key).not.toBe("");
      expect(home.legend.length).toBeGreaterThan(0);
      for (const [path, look] of rest) {
        expect(look, `${line.key} on ${path}`).toEqual(home);
      }
    }
  }, 20_000);
});

describe("long room names on the big home", () => {
  const NAMES: Record<string, string> = {
    room_0_0:
      "Living room with the big sofa, the piano and the door to the garden",
    room_0_1: "Wohnzimmerbewegungsmelderschranktreppenhausgartentür",
  };

  /** The big home with two rooms renamed long. */
  const renamed = () => {
    const fake = bigHome();
    const recorded = structuredClone(fake.state.xray);
    for (const area of fake.state.xray.areas) {
      area.name = NAMES[area.id] ?? area.name;
    }
    // The backend answers by id: asked with the names it was recorded with.
    const callWS = fake.hass.callWS as unknown as Mock<
      (message: Record<string, unknown>) => Promise<unknown>
    >;
    const answers = callWS.getMockImplementation()!;
    callWS.mockImplementation(async (message) => {
      if (message.type !== "spook/xray/connections") {
        return answers(message);
      }
      const shown = fake.state.xray;
      fake.state.xray = recorded;
      try {
        return await answers(message);
      } finally {
        fake.state.xray = shown;
      }
    });
    return fake;
  };

  it("wraps them on their tiles, never cut, and still draws every line once", async () => {
    const { wrapper } = await mountPanel(
      renamed().hass,
      "/xray?view=picture&lens=connections",
    );

    for (const [id, name] of Object.entries(NAMES)) {
      const tile = wrapper
        .findAll("[data-xray-area]")
        .find((each) =>
          new RegExp(`/xray/area/${id}(\\?|$)`, "u").test(
            each.attributes("href") ?? "",
          ),
        )!;
      expect(tile.find(".truncate").exists()).toBe(false);
      const shown = tile.find("[data-xray-tile-name]");
      expect(shown.text()).toBe(name);
      expect(shown.classes()).toContain("break-words");
    }
    expect(
      ownStrokes(wrapper)
        .map((stroke) => stroke.attributes("data-xray-line"))
        .sort(),
    ).toEqual(answer.lines.map((line) => line.key).sort());
  });

  it("wraps them on a floor, never cut", async () => {
    const { wrapper } = await mountPanel(
      renamed().hass,
      "/xray/floor/floor_0?view=picture&lens=connections",
    );

    for (const [id, name] of Object.entries(NAMES)) {
      const room = wrapper.find(`[data-xray-floor-room=${id}]`);
      expect(room.find(".truncate").exists()).toBe(false);
      const shown = room.find("[data-xray-floor-room-name]");
      expect(shown.text()).toBe(name);
      expect(shown.classes()).toContain("break-words");
    }
  });
});

describe("a home with only a hub I cannot read", () => {
  /**
   * The homes with rooms the backend reads no network of, that it still
   * draws lines to a hub in: from the registry, which hub each is behind.
   */
  const onlyHubs = Object.values(CASES.cases).filter(
    (each) =>
      each.scope.kind === "home" &&
      CASES.overviews[each.overview]!.counts.areas > 0 &&
      each.answer?.nothing &&
      each.answer.networks.length === 0 &&
      each.answer.lines.length > 0,
  );

  it("draws its lines to the hub, not the empty page", async () => {
    expect(onlyHubs.length).toBeGreaterThan(0);
    for (const each of onlyHubs) {
      const fake = homeAssistant();
      fake.state.xray = structuredClone(CASES.overviews[each.overview]!);
      fake.state.xrayLinks = structuredClone(CASES.links[each.links]!);
      const { wrapper } = await mountPanel(
        fake.hass,
        "/xray?view=picture&lens=connections",
      );

      expect(wrapper.find("[data-xray-connections-empty]").exists()).toBe(
        false,
      );
      expect(
        wrapper.findAll("[data-xray-hits] [data-xray-line-hit]").length,
      ).toBe(each.answer!.lines.length);
      wrapper.unmount();
    }
  });
});

describe("a floor or a room where only lines to a hub are known", () => {
  /**
   * The homes with rooms whose every drawn line goes to a hub: Home
   * Assistant registers which hub each device is behind, and no network
   * says the hops. Their floors and rooms, each.
   */
  const hubOnly = Object.values(CASES.cases).filter(
    (each) =>
      each.scope.kind === "home" &&
      CASES.overviews[each.overview]!.counts.areas > 0 &&
      each.answer !== null &&
      each.answer.lines.length > 0 &&
      each.answer.lines.every((line) => line.known_from === "through_hub"),
  );

  it("never says every device goes its own way: the hops are not known", async () => {
    expect(hubOnly.length).toBeGreaterThan(0);
    for (const each of hubOnly) {
      const overview = CASES.overviews[each.overview]!;
      const paths = [
        ...overview.floors.map((floor) => `/xray/floor/${floor.id}`),
        ...overview.areas
          .filter((area) => area.devices.length > 0)
          .map((area) => `/xray/area/${area.id}`),
      ];
      for (const path of paths) {
        const fake = homeAssistant();
        fake.state.xray = structuredClone(overview);
        fake.state.xrayLinks = structuredClone(CASES.links[each.links]!);
        const { wrapper } = await mountPanel(
          fake.hass,
          `${path}?view=picture&lens=connections`,
        );
        const said = wrapper.text();

        expect(said, path).toContain("xray.connections");
        expect(said, path).not.toMatch(/\.say_none(_known)?>/u);
        wrapper.unmount();
      }
    }
  });
});

describe("a floor whose only way to another floor is a line to a hub", () => {
  // A Hue Bridge downstairs, its lamps upstairs, nothing else crossing:
  // the line still leads up, and is drawn and picked there.
  const crossing = Object.values(CASES.cases).filter(
    (each) =>
      each.scope.kind === "floor" &&
      each.answer?.lines.some(
        (line) =>
          line.known_from === "through_hub" &&
          [line.from.kind, line.to.kind].some((kind) =>
            ["above", "below", "loose"].includes(kind),
          ),
      ),
  );

  it("draws every line it has, a line to a hub elsewhere too", async () => {
    expect(crossing.length).toBeGreaterThan(0);
    for (const each of crossing) {
      const fake = homeAssistant();
      fake.state.xray = structuredClone(CASES.overviews[each.overview]!);
      fake.state.xrayLinks = structuredClone(CASES.links[each.links]!);
      const { wrapper } = await mountPanel(
        fake.hass,
        `/xray/floor/${each.scope.id}?view=picture&lens=connections`,
      );
      const drawn = new Set(
        wrapper
          .findAll("[data-xray-hits] [data-xray-line-hit]")
          .map((hit) => hit.attributes("data-xray-line-hit")),
      );

      expect(
        each
          .answer!.lines.map((line) => line.key)
          .filter((key) => !drawn.has(key)),
        each.scope.id!,
      ).toEqual([]);
      wrapper.unmount();
    }
  });
});

describe("a line to a hub that does not reach its device, on a floor", () => {
  const floorCase = Object.values(CASES.cases).find(
    (each) =>
      each.overview === big.overview &&
      each.links === big.links &&
      each.scope.kind === "floor" &&
      each.scope.id === "floor_0",
  )!;

  it("says who says so: the bridge, a message tried, or neither when it cannot tell", async () => {
    const unreachable = floorCase.answer!.lines.filter(
      (line) => line.status === "unreachable",
    );
    // Who says so is the backend's word on the line, folded too.
    const said = new Map<string, string>();
    for (const line of unreachable) {
      const folded = line.from.kind !== "device";
      said.set(
        line.key,
        line.unreachable_by === null
          ? "folded_unsaid"
          : line.unreachable_by === "bridge"
            ? folded
              ? "folded_unreachable"
              : "unreachable"
            : folded
              ? "folded_tried"
              : "tried",
      );
    }
    // All three on this floor: a Hue bulb its bridge says, a Z-Wave node
    // tried, and Z-Wave nodes below folded into one line, every one of
    // them tried: a message did not arrive, never their hub's word.
    expect(new Set(said.values())).toEqual(
      new Set(["unreachable", "tried", "folded_tried"]),
    );

    const fake = bigHome();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/floor_0?view=picture&lens=connections",
    );
    for (const [key, word] of said) {
      const hit = wrapper
        .findAll("[data-xray-hits] [data-xray-line-hit]")
        .find((each) => each.attributes("data-xray-line-hit") === key)!;
      await hit.trigger("keydown", { key: "Enter" });
      const facts = wrapper.find("[data-xray-line-card-facts]").text();

      expect(facts, key).toMatch(
        new RegExp(`xray\\.connections\\.line\\.${word}[ >]`, "u"),
      );
      // A bridge's word is no strength. A try did not get there: no weak
      // signal to speak of. A folded line cannot say whose: a try, or a
      // reading at the floor beside a bridge's word, so it claims neither.
      if (word.endsWith("unreachable")) {
        expect(facts, key).not.toMatch(/line\.strength\.(none|failed)[ >]/u);
      } else {
        expect(facts, key).toMatch(
          word.endsWith("tried")
            ? /line\.strength\.failed[ >]/u
            : /line\.strength\.unsure[ >]/u,
        );
        expect(facts, key).not.toMatch(/line\.hub_weak[ >]/u);
      }
      await hit.trigger("keydown", { key: "Enter" });
    }
  });

  it("names the bridge that says it, not the floor its hub is folded into", async () => {
    // A Hue bulb here, its bridge downstairs: the far end is a floor.
    const folded = floorCase.answer!.lines.filter(
      (line) =>
        line.status !== null &&
        line.from.kind === "device" &&
        line.to.kind === "below",
    );
    expect(folded.length).toBeGreaterThan(0);

    const fake = bigHome();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/floor_0?view=picture&lens=connections",
    );
    for (const line of folded) {
      const by = floorCase.answer!.devices.find(
        (each) => line.from.kind === "device" && each.id === line.from.id,
      )!.says!.by;
      const hit = wrapper
        .findAll("[data-xray-hits] [data-xray-line-hit]")
        .find((each) => each.attributes("data-xray-line-hit") === line.key)!;
      await hit.trigger("keydown", { key: "Enter" });
      const facts = wrapper.find("[data-xray-line-card-facts]").text();

      expect(facts, line.key).toContain(`"hub":"${by}"`);
      expect(facts, line.key).not.toContain(
        "xray.connections.floor.downstairs",
      );
      await hit.trigger("keydown", { key: "Enter" });
    }
  });

  it("words a weak line of devices folded from below as theirs, not one device's", async () => {
    // Many Zigbee devices downstairs on one line to the coordinator here:
    // as weak as the weakest of them.
    const folded = floorCase.answer!.lines.filter(
      (line) =>
        line.from.kind === "below" &&
        line.known_from === "through_hub" &&
        isWeak(line.strength ?? undefined) &&
        line.status !== "unreachable",
    );
    expect(folded.length).toBeGreaterThan(0);

    const { wrapper } = await mountPanel(
      bigHome().hass,
      "/xray/floor/floor_0?view=picture&lens=connections",
    );
    for (const line of folded) {
      const hit = wrapper
        .findAll("[data-xray-hits] [data-xray-line-hit]")
        .find((each) => each.attributes("data-xray-line-hit") === line.key)!;
      await hit.trigger("keydown", { key: "Enter" });
      const facts = wrapper.find("[data-xray-line-card-facts]").text();

      expect(facts, line.key).toContain(
        "xray.connections.line.hub_weak_folded",
      );
      expect(facts, line.key).not.toMatch(/line\.hub_weak[ >]/u);
      expect(hit.attributes("aria-label"), line.key).toContain(
        "xray.connections.line.hub_weak_folded",
      );
      await hit.trigger("keydown", { key: "Enter" });
    }
  });

  it("points at their own floor for what a hub says of devices folded from there", async () => {
    const folded = floorCase.answer!.lines.filter(
      (line) => line.from.kind === "below" && line.status !== null,
    );
    expect(folded.length).toBeGreaterThan(0);

    const { wrapper } = await mountPanel(
      bigHome().hass,
      "/xray/floor/floor_0?view=picture&lens=connections",
    );
    for (const line of folded) {
      const hit = wrapper
        .findAll("[data-xray-hits] [data-xray-line-hit]")
        .find((each) => each.attributes("data-xray-line-hit") === line.key)!;

      expect(hit.attributes("aria-label"), line.key).toContain(
        "xray.connections.line.folded_floor",
      );
    }
  });
});

describe("a line with no signal to speak of", () => {
  // `none` is two things. A reading at the floor, heard all the same, like
  // a Zigbee child with an LQI near 0 or a box's `verylow`. And a message
  // that was tried and did not get through, like a Z-Wave node gone dead:
  // its line to the hub carries none, and its network says it tried.
  const strings = () =>
    JSON.parse(
      readFileSync(
        join(
          import.meta.dirname,
          "../../../custom_components/spook/translations/en.json",
        ),
        "utf8",
      ),
    ).config_panel.xray.connections;

  /** The facts of the card of a line of the whole home, picked by keyboard. */
  const factsOf = async (wrapper: VueWrapper, key: string) => {
    const hit = wrapper
      .findAll("[data-xray-hits] [data-xray-line-hit]")
      .find((each) => each.attributes("data-xray-line-hit") === key)!;
    await hit.trigger("keydown", { key: "Enter" });
    const facts = wrapper.find("[data-xray-line-card-facts]").text();
    await hit.trigger("keydown", { key: "Enter" });
    return facts;
  };

  it("says a message tried did not get there, not that the signal is weak", async () => {
    const tried = answer.lines.filter(
      (line) =>
        line.strength === "none" &&
        line.status === "unreachable" &&
        answer.devices.some(
          (device) =>
            line.from.kind === "device" &&
            device.id === line.from.id &&
            device.says?.status !== "unreachable",
        ),
    );
    expect(tried.length).toBeGreaterThan(0);

    const wrapper = await open();
    for (const line of tried) {
      const facts = await factsOf(wrapper, line.key);

      expect(facts, line.key).toMatch(/line\.strength\.failed[ >]/u);
      expect(facts, line.key).not.toMatch(/line\.strength\.none[ >]/u);
      expect(facts, line.key).not.toMatch(/line\.hub_weak[ >]/u);
    }
  });

  it("says a reading at the floor is hardly any signal", () => {
    // Read like the page reads them: one of these homes has no room, and
    // the page draws no picture of it to pick a line in.
    const heard = Object.values(CASES.cases).filter(
      (each) =>
        each.scope.kind === "home" &&
        each.answer?.lines.some(
          (line) => line.strength === "none" && line.status === null,
        ),
    );
    expect(heard.length).toBeGreaterThan(0);

    const echo = (key: string) => key;
    for (const each of heard) {
      const overview = CASES.overviews[each.overview]!;
      const connections = connectionsFromAnswer(
        each.answer!,
        readHome(overview),
        overview,
      );
      const lines = connections.lines.filter(
        (line) => line.strength === "none" && line.status === undefined,
      );
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        const { facts } = lineSentences(line, { from: "a", to: "b" }, echo);

        expect(facts, line.key).toContain(
          "xray.connections.line.strength.none",
        );
        expect(facts, line.key).not.toContain(
          "xray.connections.line.strength.failed",
        );
      }
    }
  });

  it("never says a hub's word of a floor as if it were one device", () => {
    const echo = (key: string) => key;
    const line = {
      protocol: "zigbee" as const,
      strength: "strong" as const,
      strengthByWord: false,
      probably: false,
      throughHub: true,
      unreachableBy: undefined,
      statusLast: false,
    };
    for (const status of ["reached", "issue", "one_way"] as const) {
      const folded = lineSentences(
        { ...line, status },
        { from: "upstairs", to: "Hue Bridge", folded: "floor" },
        echo,
      ).facts;
      const own = lineSentences(
        { ...line, status },
        { from: "Bulb", to: "Hue Bridge" },
        echo,
      ).facts;

      // What the worst word of its devices says of at least one of them,
      // a word of its own for each: a warning is never read as reached.
      expect(folded, status).toContain(
        `xray.connections.line.folded_${status}`,
      );
      expect(folded, status).toContain("xray.connections.line.folded_floor");
      expect(folded, status).not.toContain(`xray.connections.line.${status}`);
      expect(own, status).toContain(`xray.connections.line.${status}`);

      // Devices on no floor have no floor to show their own word on.
      const loose = lineSentences(
        { ...line, status },
        { from: "Not on a floor", to: "Hue Bridge", folded: "home" },
        echo,
      ).facts;
      expect(loose, status).toContain("xray.connections.line.folded_home");
      expect(loose, status).not.toContain("xray.connections.line.folded_floor");
    }

    // Not reached, folded: a hub's word or a try, nobody here knows whose.
    const unsaid = lineSentences(
      {
        ...line,
        strength: "none",
        status: "unreachable",
        unreachableBy: undefined,
      },
      { from: "downstairs", to: "Z-Wave stick", folded: "floor" },
      echo,
    ).facts;
    expect(unsaid).toContain("xray.connections.line.folded_unsaid");
    expect(unsaid).not.toContain("xray.connections.line.folded_unreachable");
    expect(unsaid).toContain("xray.connections.line.folded_floor");

    // Not reached by the bridge's own word: the hub says so, of at least
    // one of them.
    const bridge = lineSentences(
      {
        ...line,
        strength: "none",
        status: "unreachable",
        unreachableBy: "bridge",
      },
      { from: "upstairs", to: "Hue Bridge", folded: "floor" },
      echo,
    ).facts;
    expect(bridge).toContain("xray.connections.line.folded_unreachable");
    expect(bridge).not.toContain("xray.connections.line.folded_unsaid");

    // The bridge's word from before Home Assistant lost it: its last.
    const cached = lineSentences(
      {
        ...line,
        strength: "none",
        status: "unreachable",
        unreachableBy: "bridge",
        statusLast: true,
      },
      { from: "upstairs", to: "Hue Bridge", folded: "floor" },
      echo,
    ).facts;
    expect(cached).toContain("xray.connections.line.folded_unreachable");
    expect(cached).toContain("xray.focus.route.reach_last");

    // Every one not reached was a message tried: no word of the hub.
    const tried = lineSentences(
      {
        ...line,
        strength: "none",
        status: "unreachable",
        unreachableBy: "tried",
      },
      { from: "downstairs", to: "Z-Wave stick", folded: "floor" },
      echo,
    ).facts;
    expect(tried).toContain("xray.connections.line.folded_tried");
    expect(tried).not.toContain("xray.connections.line.folded_unreachable");
    expect(tried).not.toContain("xray.connections.line.folded_unsaid");

    // Nobody can tell whose: never then that it is the last the hub said.
    const mixed = lineSentences(
      {
        ...line,
        strength: "none",
        status: "unreachable",
        unreachableBy: undefined,
        statusLast: true,
      },
      { from: "upstairs", to: "Hue Bridge", folded: "floor" },
      echo,
    ).facts;
    expect(mixed).toContain("xray.connections.line.folded_unsaid");
    expect(mixed).not.toContain("xray.focus.route.reach_last");

    // A device its hub says nothing of folds in too, and leaves the word
    // as it was: reached says only what the hub reports on.
    expect(strings().line.folded_reached).toMatch(/reports on/u);

    // One device upstairs folds into a line too: what a folded line says
    // never counts its devices, nor claims a word for all of them.
    const said = strings().line;
    for (const key of [
      "folded_reached",
      "folded_issue",
      "folded_one_way",
      "folded_unreachable",
      "folded_tried",
      "folded_unsaid",
      "hub_weak_folded",
    ]) {
      expect(said[key], key).toBeTypeOf("string");
      expect(said[key], key).not.toMatch(/\b(several|each|all|every|these)\b/i);
    }
  });

  it("never calls a bulb heard one way a weak reading: its bridge only says one way", async () => {
    // A Hue Bridge says a bulb talks to it one way only, and nothing of how
    // strong: weak for that, drawn and counted so, never a reading.
    const heard = answer.devices.filter(
      (device) =>
        device.says?.status === "one_way" &&
        isWeak(device.strength ?? undefined),
    );
    expect(heard.length).toBeGreaterThan(0);
    const lines = answer.lines.filter(
      (line) =>
        line.status === "one_way" &&
        heard.some(
          (device) => line.from.kind === "device" && line.from.id === device.id,
        ),
    );
    expect(lines.length).toBeGreaterThan(0);

    const wrapper = await open();
    for (const line of lines) {
      const facts = await factsOf(wrapper, line.key);

      expect(facts, line.key).toMatch(/line\.one_way[ >]/u);
      expect(facts, line.key).not.toMatch(/line\.strength\./u);
      expect(facts, line.key).not.toMatch(/line\.hub_weak/u);
      // Still weak to the eye.
      const stroke = strokes(wrapper).find(
        (each) => each.attributes("data-xray-line") === line.key,
      )!;
      expect(strengthOf(stroke)).toBe("weak");
    }
  });

  it("keeps a weak reading a reading, whatever its bridge says besides", () => {
    const echo = (key: string) => key;
    const measured = lineSentences(
      {
        protocol: "zigbee",
        strength: "weak",
        strengthByWord: false,
        probably: false,
        throughHub: true,
        status: "reached",
        unreachableBy: undefined,
        statusLast: false,
      },
      { from: "Shutter", to: "TaHoma" },
      echo,
    ).facts;

    expect(measured).toContain("xray.connections.line.strength.weak");
    expect(measured).toContain("xray.connections.line.hub_weak");

    // Measured weak, folded with a bulb its bridge hears one way: still a
    // reading, the worst status says nothing of who rates it.
    const folded = lineSentences(
      {
        protocol: "zigbee",
        strength: "weak",
        strengthByWord: false,
        probably: false,
        throughHub: true,
        status: "one_way",
        unreachableBy: undefined,
        statusLast: false,
      },
      { from: "upstairs", to: "Hue Bridge", folded: "floor" },
      echo,
    ).facts;
    expect(folded).toContain("xray.connections.line.strength.weak");
    expect(folded).toContain("xray.connections.line.hub_weak_folded");
  });

  it("words a weak line to a hub for every network that says it", () => {
    // A box like Overkiz measures its devices' signal: nothing the device
    // reports itself. The sentence holds for either.
    expect(strings().line.hub_weak).not.toMatch(/report|itself/iu);
  });

  it("tells the keyboard both steps of Escape on a line", () => {
    // Picked, the first lets go and the focus stays on it; the next goes
    // back to the picture. See `onLineKeydown`.
    const { group } = strings().line;

    expect(group).toMatch(/Escape lets go/u);
    expect(group).toMatch(/then goes back to the picture/u);
  });

  it("words both apart, and the legend both at once", () => {
    const { legend, line } = strings();

    expect(line.strength.none).not.toMatch(/get there|arriv|deliver|reach/iu);
    expect(line.strength.failed).toMatch(/did not get there/iu);
    expect(legend.none).toMatch(/weak/iu);
    expect(legend.none).toMatch(/fail/iu);
  });
});

describe("a line's card on the big home, on its way to a mouse", () => {
  const words = (text: string | undefined) => text?.replace(/\s+/gu, "");
  const cardOf = (wrapper: VueWrapper) =>
    words(wrapper.find("[data-xray-line-card]").text());
  /** Two lines that say different things. */
  const twoLines = (wrapper: VueWrapper) => {
    const [one, ...rest] = hits(wrapper);
    const other = rest.find(
      (each) => each.attributes("aria-label") !== one!.attributes("aria-label"),
    )!;
    return [one!, other] as const;
  };
  // Into the picture around it: a leave to nothing is out of the page.
  const mouse = (x: number, y: number) => ({
    pointerType: "mouse",
    clientX: x,
    clientY: y,
    relatedTarget: document.body,
  });
  const moveTo = async (wrapper: VueWrapper, x: number, y: number) => {
    document.body.dispatchEvent(
      new MouseEvent("pointermove", { bubbles: true, clientX: x, clientY: y }),
    );
    await wrapper.vm.$nextTick();
  };
  /** The card under the picture, 400 wide, from 400 down. */
  const placeCard = (wrapper: VueWrapper) =>
    vi
      .spyOn(
        wrapper.find("[data-xray-line-card]").element,
        "getBoundingClientRect",
      )
      .mockReturnValue(
        DOMRect.fromRect({ x: 0, y: 400, width: 400, height: 80 }),
      );

  it("stays while the mouse crosses another line to it, and on it, until Escape", async () => {
    const wrapper = await open();
    const [line, crossed] = twoLines(wrapper);
    await line.trigger("pointerenter", mouse(100, 100));
    placeCard(wrapper);

    await line.trigger("pointerleave", mouse(100, 102));
    await crossed.trigger("pointerenter", mouse(110, 200));
    await moveTo(wrapper, 110, 200);
    expect(cardOf(wrapper)).toBe(words(line.attributes("aria-label")));

    await crossed.trigger("pointerleave", mouse(115, 210));
    await moveTo(wrapper, 150, 420);
    expect(cardOf(wrapper)).toBe(words(line.attributes("aria-label")));

    // Dismissed without moving the mouse.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await wrapper.vm.$nextTick();
    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(false);
  });

  it("gives way once the mouse heads elsewhere, or rests on another line", async () => {
    const wrapper = await open();
    const [line, crossed] = twoLines(wrapper);

    // Away from the card: gone, as before.
    await line.trigger("pointerenter", mouse(100, 100));
    placeCard(wrapper);
    await line.trigger("pointerleave", mouse(100, 102));
    await moveTo(wrapper, 900, 110);
    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(false);

    // Resting on a line on the way: that line's card, after a moment.
    vi.useFakeTimers();
    try {
      await line.trigger("pointerenter", mouse(100, 100));
      placeCard(wrapper);
      await line.trigger("pointerleave", mouse(100, 102));
      await crossed.trigger("pointerenter", mouse(110, 200));
      await moveTo(wrapper, 110, 200);
      expect(cardOf(wrapper)).toBe(words(line.attributes("aria-label")));
      vi.advanceTimersByTime(1_000);
      await wrapper.vm.$nextTick();
      expect(cardOf(wrapper)).toBe(words(crossed.attributes("aria-label")));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a picked line on a floor or in a room, out of view in the list", () => {
  it.each(["/xray/floor/floor_0", "/xray/area/room_0_1"])(
    "stays picked through an Escape in the list, on %s",
    async (path) => {
      const { wrapper, router } = await mountPanel(
        bigHome().hass,
        `${path}?view=picture&lens=connections`,
      );
      const key = hits(wrapper)[0]!.attributes("data-xray-line-hit")!;
      const hitOf = () =>
        hits(wrapper).find(
          (each) => each.attributes("data-xray-line-hit") === key,
        )!;
      await hitOf().trigger("keydown", { key: "Enter" });
      expect(hitOf().attributes("aria-pressed")).toBe("true");

      await router.push({
        query: { ...router.currentRoute.value.query, view: "list" },
      });
      await flushPromises();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await flushPromises();

      // Back in the picture, as the whole home keeps it: still picked.
      await router.push({
        query: { ...router.currentRoute.value.query, view: "picture" },
      });
      await flushPromises();
      expect(hitOf().attributes("aria-pressed")).toBe("true");
      expect(wrapper.find("[data-xray-line-card]").exists()).toBe(true);
    },
  );
});
