/** The room a readable picture gets on its page. */
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, ref } from "vue";
import { useReadablePane } from "../src/composables/xray-readable";

afterEach(() => {
  vi.unstubAllGlobals();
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
  const pane = {
    clientWidth: 390,
    clientHeight: height,
    getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: () => [],
  } as unknown as HTMLElement;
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
  return readable;
};

describe("the room of a readable picture", () => {
  it("is the pane less the frame under it", async () => {
    const readable = paneOf(700, 100);
    await nextTick();

    expect(readable.value.room).toBe(600);
  });

  it("keeps 360 pixels on a short phone, like the room picture, and lets the pane grow", async () => {
    // A phone on its side: 85% of 375 less the frame leaves no room.
    const readable = paneOf(320, 100);
    await nextTick();

    expect(readable.value.room).toBe(360);
  });
});
