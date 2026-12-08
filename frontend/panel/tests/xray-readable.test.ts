/** The room a readable picture gets on its page. */
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, ref } from "vue";
import { useReadablePane } from "../src/composables/xray-readable";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

/** A pane as tall as given, with a frame under its picture. */
const paneOf = (height: number, frame: number) => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // In the page: a style is only computed for what is in it.
  const pane = document.body.appendChild(document.createElement("div"));
  Object.defineProperty(pane, "clientWidth", { value: 390 });
  Object.defineProperty(pane, "clientHeight", {
    get: () => height,
    configurable: true,
  });
  const under = { offsetHeight: frame } as HTMLElement;

  // Like a template ref: there once the page is drawn.
  const paneRef = ref<HTMLElement | null>(null);
  let readable!: ReturnType<typeof useReadablePane>;
  mount(
    defineComponent({
      setup() {
        readable = useReadablePane(paneRef, ref(under), 12);
        return () => h("div");
      },
    }),
  );
  paneRef.value = pane;
  return { readable, pane };
};

describe("the room of a readable picture", () => {
  it("is the pane less the frame under it", async () => {
    const { readable } = paneOf(700, 100);
    await nextTick();

    expect(readable.value.room).toBe(600);
  });

  it("keeps 360 pixels on a short phone, like the room picture, and lets the pane grow", async () => {
    // A phone on its side: 85% of 375 less the frame leaves no room.
    const { readable } = paneOf(320, 100);
    await nextTick();

    expect(readable.value.room).toBe(360);
  });

  it("shrinks again when the screen does, not held up by its own picture", async () => {
    // Below lg the pane is at least 85% of the screen, and as tall as the
    // picture in it: the picture of a taller screen would keep it so.
    const { readable, pane } = paneOf(900, 100);
    await nextTick();
    // The screen turns: 85% of it is 600 now, the pane is still 900.
    pane.style.minHeight = "600px";
    window.dispatchEvent(new Event("resize"));

    expect(readable.value.room).toBe(500);
  });
});
