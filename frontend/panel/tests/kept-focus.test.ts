/**
 * Focus that was inside a thing that went moves on to the nearest thing
 * that stays. A component inside another can keep the focus itself: then
 * the one around it leaves it where it is.
 */
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { defineComponent, h, ref, useTemplateRef } from "vue";
import { useKeptFocus } from "../src/composables/kept-focus";

afterEach(() => {
  document.body.innerHTML = "";
});
enableAutoUnmount(afterEach);

/** Two buttons; the first goes with `gone`, and the second takes its focus. */
const Inner = defineComponent({
  props: { gone: { type: Boolean, required: true } },
  setup(props) {
    const box = useTemplateRef<HTMLElement>("box");
    const stays = useTemplateRef<HTMLElement>("stays");
    useKeptFocus(box, () => stays.value);
    return () =>
      h("div", { ref: "box" }, [
        props.gone ? null : h("button", { id: "goes" }, "Goes"),
        h("button", { id: "stays", ref: "stays" }, "Stays"),
      ]);
  },
});

/**
 * Around it, a title that takes the focus when something inside goes. With
 * `keeps`, the inner part keeps its own; without, it has none to keep it.
 */
const Outer = defineComponent({
  props: {
    gone: { type: Boolean, required: true },
    keeps: { type: Boolean, required: true },
  },
  setup(props) {
    const page = useTemplateRef<HTMLElement>("page");
    const title = useTemplateRef<HTMLElement>("title");
    useKeptFocus(page, () => title.value);
    return () =>
      h("div", { ref: "page" }, [
        h("h2", { id: "title", ref: "title", tabindex: -1 }, "Title"),
        props.keeps
          ? h(Inner, { gone: props.gone })
          : props.gone
            ? null
            : h("button", { id: "goes" }, "Goes"),
      ]);
  },
});

const mountOuter = async (keeps: boolean) => {
  const gone = ref(false);
  const wrapper = mount(
    defineComponent({
      setup: () => () => h(Outer, { gone: gone.value, keeps }),
    }),
    { attachTo: document.body },
  );
  (document.getElementById("goes") as HTMLElement).focus();
  expect(document.activeElement?.id).toBe("goes");

  gone.value = true;
  await flushPromises();
  return wrapper;
};

describe("the focus that is kept", () => {
  it("moves to the nearest thing that stays when what had it goes", async () => {
    await mountOuter(false);

    expect(document.activeElement?.id).toBe("title");
  });

  it("stays where a part inside put it, not taken again by the one around it", async () => {
    await mountOuter(true);

    expect(document.activeElement?.id).toBe("stays");
  });
});
