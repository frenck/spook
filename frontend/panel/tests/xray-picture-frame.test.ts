/** The frame under a picture: the zoom, and what it passes on to the picture. */
import ui from "@nuxt/ui/vue-plugin";
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shallowRef } from "vue";
import XrayPictureFrame from "../src/components/xray/XrayPictureFrame.vue";
import { HASS } from "../src/hass";
import { homeAssistant } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
});

const framed = (
  zoom: Record<string, boolean> = { canZoomIn: true, canZoomOut: true },
) => {
  const handlers = {
    keydown: vi.fn(),
    pointerup: vi.fn(),
    pointercancel: vi.fn(),
  };
  const picture = {
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    fit: vi.fn(),
    canZoomIn: true,
    canZoomOut: true,
    ...zoom,
  };
  const wrapper = mount(XrayPictureFrame, {
    attachTo: document.body,
    props: { picture, handlers },
    slots: { default: "<ul data-legend><li>A legend</li></ul>" },
    global: {
      plugins: [ui],
      provide: { [HASS as symbol]: shallowRef(homeAssistant().hass) },
    },
  });
  return { wrapper, handlers, picture };
};

describe("the frame of a picture", () => {
  it("passes the keyboard on from a button in it, so the arrows still pan after Zoom in", async () => {
    const { wrapper, handlers } = framed();

    await wrapper.find("[data-xray-frame-zoom] button").trigger("keydown", {
      key: "ArrowLeft",
    });

    expect(handlers.keydown).toHaveBeenCalledOnce();
  });

  it("lets go of a pan when the pointer comes up over it", async () => {
    const { wrapper, handlers } = framed();

    await wrapper.find("[data-legend]").trigger("pointerup");
    await wrapper.find("[data-legend]").trigger("pointercancel");

    expect(handlers.pointerup).toHaveBeenCalledOnce();
    expect(handlers.pointercancel).toHaveBeenCalledOnce();
  });

  it("zooms the picture, and says when it cannot", async () => {
    const { wrapper, picture } = framed({ canZoomIn: false, canZoomOut: true });

    const [zoomIn, zoomOut, fit] = wrapper.findAll(
      "[data-xray-frame-zoom] button",
    );
    expect(zoomIn!.attributes("disabled")).toBeDefined();
    await zoomOut!.trigger("click");
    await fit!.trigger("click");

    expect(picture.zoomOut).toHaveBeenCalledOnce();
    expect(picture.fit).toHaveBeenCalledOnce();
  });

  it("keeps a press or a wheel on the zoom off the picture", () => {
    const { wrapper } = framed();
    const reached: string[] = [];
    for (const kind of ["pointerdown", "wheel"]) {
      document.body.addEventListener(kind, () => reached.push(kind));
    }

    for (const kind of ["pointerdown", "wheel"]) {
      wrapper
        .find("[data-xray-frame-zoom] button")
        .element.dispatchEvent(new Event(kind, { bubbles: true }));
    }

    expect(reached).toEqual([]);
  });
});

describe("what Fit says it does", () => {
  const fitLabel = (picture: Record<string, boolean>) =>
    framed(picture)
      .wrapper.find("[data-xray-frame-fit]")
      .attributes("aria-label");

  it("fits a picture without a readable rest, and one that rests whole", () => {
    expect(fitLabel({})).toContain("xray.picture.fit");
    expect(fitLabel({ canShowWhole: false, restsWhole: true })).toContain(
      "xray.picture.fit",
    );
  });

  it("goes back to where it opened when it cannot show whole", () => {
    expect(fitLabel({ canShowWhole: false, restsWhole: false })).toContain(
      "xray.picture.back_to_start",
    );
  });

  it("shows whole, or goes back to a size that reads", () => {
    expect(fitLabel({ canShowWhole: true, fitShowsWhole: true })).toContain(
      "xray.picture.show_whole",
    );
    expect(fitLabel({ canShowWhole: true, fitShowsWhole: false })).toContain(
      "xray.picture.back_to_readable",
    );
  });
});

describe("what Fit says it did", () => {
  it("says it is back to a size that reads when whole stops fitting", async () => {
    const { wrapper, picture } = framed({
      canShowWhole: true,
      showingWhole: false,
      fitShowsWhole: true,
    });
    const status = wrapper.find("[data-xray-frame-status]");
    await wrapper.setProps({
      picture: { ...picture, showingWhole: true, fitShowsWhole: false },
    });
    expect(status.text()).toContain("xray.picture.shown_whole");

    // A phone turned on its side: whole no longer fits, and it went back.
    await wrapper.setProps({
      picture: {
        ...picture,
        canShowWhole: false,
        showingWhole: false,
        fitShowsWhole: false,
      },
    });

    expect(status.text()).toContain("xray.picture.shown_readable");
  });
});
