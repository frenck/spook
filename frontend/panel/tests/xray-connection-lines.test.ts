/**
 * What the lines of Connections do with the focus when a live change takes
 * the picked line: its card goes, Let go with it, and the focus goes to the
 * picture instead of nowhere. And where a picked line's card floats on a
 * phone.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { defineComponent, h, ref } from "vue";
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
