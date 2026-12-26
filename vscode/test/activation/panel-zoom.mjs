import assert from "node:assert/strict";

import { chromium } from "playwright";

import {
  fillFullPanel,
  fullPages,
  localizedPages,
  openPanel,
} from "./panel-pages.mjs";
import { applyTheme, themes } from "./panel-themes.mjs";

// A panel of 640 pixels at 200% has room for 320. German has the longest words
// and Chinese the densest lines.
const languages = ["de", "zh-cn"];
const width = 320;

const browser = await chromium.launch();
const mistakes = [];
try {
  for (const language of languages) {
    const { bundle } = await localizedPages(language);
    for (const [view, page] of Object.entries(await fullPages(bundle))) {
      const { tab, errors } = await openPanel(browser, page.html);
      await tab.setViewportSize({ width, height: 700 });
      await tab.emulateMedia({ reducedMotion: "reduce" });
      await applyTheme(tab, "light");
      await fillFullPanel(tab, page);

      for (const theme of Object.keys(themes)) {
        await applyTheme(tab, theme);
        const found = await tab.evaluate(
          inspect,
          theme.startsWith("high contrast"),
        );
        mistakes.push(
          ...found.map((what) => [language, view, theme, what].join(" · ")),
        );
      }
      assert.deepEqual(errors, []);
      await tab.close();
    }
  }
} finally {
  await browser.close();
}
assert.deepEqual(mistakes, []);
console.log("Verified every panel at 200% in both high contrast themes");

// Runs in the page. Says what somebody would not be able to read or tell apart.
function inspect(highContrast) {
  const found = [];
  const visible = (node) => node.checkVisibility({ visibilityProperty: true });
  const name = (node) =>
    node.tagName.toLowerCase() +
    " “" +
    (node.textContent || node.value || "").trim().slice(0, 30) +
    "”";
  const disabled = (node) =>
    !!node.closest(":disabled,[aria-disabled=true],[aria-hidden=true]");

  const texts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const parent = node.parentElement;
    if (!node.data.trim() || !visible(parent)) continue;
    if (parent.closest("script,style,template,option,legend,svg")) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    texts.push({ node, parent, lines: [...range.getClientRects()] });
  }

  if (document.documentElement.scrollWidth > window.innerWidth)
    found.push("the page scrolls sideways");
  for (const { parent, lines } of texts) {
    const size = parseFloat(getComputedStyle(parent).fontSize);
    if (lines.some(({ right }) => right > window.innerWidth + 1))
      found.push("past the edge: " + name(parent));
    if (lines.length > 3 && lines.every(({ width }) => width < size * 2.5))
      found.push("squeezed into a column of letters: " + name(parent));
  }

  // The full text of something cut off has to be somewhere: a title gives it.
  for (const node of document.querySelectorAll("body *")) {
    if (!visible(node) || node.closest("svg,[title]")) continue;
    const { overflowX } = getComputedStyle(node);
    if (
      ["hidden", "clip"].includes(overflowX) &&
      node.scrollWidth > node.clientWidth + 1 &&
      !node.matches("legend")
    )
      found.push("cut off: " + name(node));
  }
  const canvas = document.createElement("canvas").getContext("2d");
  for (const node of document.querySelectorAll("select,input[placeholder]")) {
    const style = getComputedStyle(node);
    const text = node.selectedOptions?.[0]?.textContent ?? node.placeholder;
    canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const arrow = node.matches("select") ? 14 : 0;
    const room =
      node.clientWidth -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight) -
      arrow;
    if (visible(node) && canvas.measureText(text).width > room + 1)
      found.push("cut off in its field: " + text);
  }

  const apart = (a, b) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) < 2 ||
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) < 4;
  // Text that is cut off stays inside its box, whatever its own size says.
  const isWhole = (node) =>
    !node ||
    (getComputedStyle(node).overflowX === "visible" &&
      isWhole(node.parentElement));
  const whole = texts.filter(({ parent }) => isWhole(parent));
  whole.forEach((one, i) => {
    for (const other of whole.slice(i + 1))
      if (one.lines.some((a) => other.lines.some((b) => !apart(a, b))))
        found.push(name(one.parent) + " overlaps " + name(other.parent));
  });

  const buttons = [...document.querySelectorAll("button")]
    .filter((node) => visible(node) && isFilled(node))
    .map((node) => ({ node, box: node.getBoundingClientRect() }));
  buttons.forEach(({ node, box }, i) => {
    for (const { node: other, box: next } of buttons.slice(i + 1)) {
      const across = Math.max(next.left - box.right, box.left - next.right);
      const down = Math.max(next.top - box.bottom, box.top - next.bottom);
      if (Math.max(across, down) < 2)
        found.push(name(node) + " touches " + name(other));
    }
  });

  // What is chosen has to differ in shape as well, not only in colour.
  for (const attribute of ["aria-selected", "aria-pressed"]) {
    for (const chosen of document.querySelectorAll(`[${attribute}=true]`)) {
      const other = [...chosen.parentElement.children].find(
        (node) => node.getAttribute(attribute) === "false",
      );
      if (other && shape(chosen) === shape(other))
        found.push("chosen only by colour: " + name(chosen));
    }
  }

  if (highContrast)
    for (const { parent } of texts) {
      if (disabled(parent)) continue;
      const ratio = contrast(parent);
      if (ratio < 4.5)
        found.push("contrast " + ratio.toFixed(1) + ": " + name(parent));
    }
  return [...new Set(found)];

  function isFilled(node) {
    return colour(getComputedStyle(node).backgroundColor)[3] > 0;
  }

  function shape(node) {
    const style = getComputedStyle(node);
    return [
      style.fontWeight,
      style.borderWidth,
      style.textDecorationLine,
      style.boxShadow === "none",
    ].join();
  }

  function colour(value) {
    const pixel = new OffscreenCanvas(1, 1).getContext("2d");
    pixel.fillStyle = value;
    pixel.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  }

  function over([r, g, b, a], under) {
    return [r, g, b].map((part, i) => part * a + under[i] * (1 - a));
  }

  function luminance(rgb) {
    const [r, g, b] = rgb.map((part) => {
      const c = part / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function contrast(node) {
    const layers = [];
    for (let at = node; at; at = at.parentElement)
      layers.unshift(colour(getComputedStyle(at).backgroundColor));
    const back = layers.reduce((under, layer) => over(layer, under), [0, 0, 0]);
    const front = over(colour(getComputedStyle(node).color), back);
    const [dark, light] = [luminance(front), luminance(back)].sort(
      (a, b) => a - b,
    );
    return (light + 0.05) / (dark + 0.05);
  }
}
