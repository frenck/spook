/**
 * What every frame under a picture has to keep doing, for the pages that
 * moved it out of the canvas: see `XrayPictureFrame`. And what a legend
 * does on a phone, in the frame or still on the picture.
 */
import {
  type DOMWrapper,
  flushPromises,
  type VueWrapper,
} from "@vue/test-utils";
import { expect } from "vitest";

const transformOf = (wrapper: VueWrapper) =>
  (wrapper.find("[data-xray-world]").element as HTMLElement).style.transform;

const pointer = (type: string, x: number) =>
  new PointerEvent(type, {
    pointerId: 1,
    clientX: x,
    clientY: 0,
    button: 0,
    pointerType: "mouse",
    bubbles: true,
  });

/** The arrows still move the picture after a button in the frame. */
export const expectKeysFromTheFrame = async (
  wrapper: VueWrapper,
  frame: string,
) => {
  const before = transformOf(wrapper);
  const button = wrapper.find(`${frame} [data-xray-frame-zoom] button`);
  expect(button.exists()).toBe(true);
  await button.trigger("keydown", { key: "ArrowLeft" });

  expect(transformOf(wrapper)).not.toBe(before);
};

/** A pan let go of over the frame's legend ends there. */
export const expectPanEndsOverTheFrame = async (
  wrapper: VueWrapper,
  frame: string,
) => {
  const box = wrapper.find("[data-xray-world]").element.parentElement!;
  const before = transformOf(wrapper);
  box.dispatchEvent(pointer("pointerdown", 0));
  wrapper.find(`${frame} ul`).element.dispatchEvent(pointer("pointerup", 0));
  box.dispatchEvent(pointer("pointermove", 40));
  await flushPromises();

  expect(transformOf(wrapper)).toBe(before);
};

/**
 * A legend at 12 pixels on a phone, in less room, without what only
 * explains: the names of the marks stay. From sm up it keeps its own
 * classes, untouched: a `text-xs` there would bring its line height along.
 */
export const expectCompactLegend = (
  legend: DOMWrapper<Element>,
  size = "12.5px",
) => {
  expect(legend.exists()).toBe(true);
  expect(legend.classes()).toEqual(
    expect.arrayContaining([
      `text-[${size}]`,
      "px-3.5",
      "max-sm:text-xs",
      "max-sm:px-2.5",
    ]),
  );
  expect(legend.classes()).not.toContain("text-xs");
  for (const text of legend.findAll("[data-xray-legend-text]")) {
    expect(text.classes()).toContain("max-sm:hidden");
  }
};
