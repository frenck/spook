import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Ghost } from "../../src/draft-preview/ghost";

const allow = vi.fn();
let ghost: Ghost;
let root: ShadowRoot;

const find = (selector: string) => root.querySelector<HTMLElement>(selector)!;
const face = () => find(".ghost svg").dataset.mood;
const bubble = () => find(".bubble");
const said = () =>
  [...bubble().querySelectorAll("p")].map(({ textContent }) => textContent);

beforeEach(() => {
  vi.useFakeTimers();
  document.body.append(document.createElement("home-assistant"));
  ghost = new Ghost(
    (key) => `<${key}>`,
    allow,
    () => false,
  );
  root = document.body.lastElementChild!.shadowRoot!;
});

afterEach(() => {
  document.body.replaceChildren();
  allow.mockReset();
  vi.useRealTimers();
});

it("only speaks when somebody asks", () => {
  const button = find(".ghost");
  expect(button.getAttribute("aria-label")).toBe("<name>");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  ghost.state("away");
  ghost.held(true);
  expect(bubble().hidden).toBe(true);

  button.click();
  expect(bubble().hidden).toBe(false);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(said()).toEqual(["<away>", "<held>", "<about>"]);
  button.click();
  expect(bubble().hidden).toBe(true);
});

it("closes with Escape, and keeps that to itself", () => {
  const pressed = vi.fn();
  document.body.addEventListener("keydown", pressed);
  const escape = () =>
    find(".ghost").dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        composed: true,
      }),
    );
  find(".ghost").click();
  escape();
  expect(bubble().hidden).toBe(true);
  expect(pressed).not.toHaveBeenCalled();
  escape();
  expect(pressed).toHaveBeenCalledOnce();
});

it("has a face for how things are, and a word for a screen reader", () => {
  const status = find("[role=status]");
  expect([face(), status.textContent]).toEqual(["content", ""]);
  ghost.state("away");
  expect([face(), status.textContent]).toEqual(["asleep", "<away>"]);
  ghost.state("large");
  expect([face(), status.textContent]).toEqual(["puzzled", "<large>"]);
  ghost.state("waiting");
  expect([face(), status.textContent]).toEqual(["content", "<waiting>"]);
  ghost.state();
  expect([face(), status.textContent]).toEqual(["content", ""]);
  ghost.held(true);
  expect(face()).toBe("peek");
});

it("does not mind a mistake that is gone in a moment", () => {
  ghost.state("mistake");
  vi.advanceTimersByTime(1000);
  // Another letter, and it is still not right.
  ghost.state("mistake");
  expect(face()).toBe("content");
  ghost.state();
  vi.advanceTimersByTime(5000);
  expect(face()).toBe("content");

  ghost.state("mistake");
  vi.advanceTimersByTime(1000);
  ghost.state("mistake");
  vi.advanceTimersByTime(500);
  expect(face()).toBe("puzzled");
});

it("is startled for a moment, and then as it was", () => {
  ghost.held(true);
  ghost.startle();
  expect(face()).toBe("spooked");
  vi.advanceTimersByTime(3000);
  expect(face()).toBe("peek");
});

it("reads in the direction of Home Assistant", () => {
  const host = root.host as HTMLElement;
  const view = document.createElement("div");
  view.getBoundingClientRect = () => ({ left: 200, right: 800 }) as DOMRect;
  const width = vi.spyOn(document.body, "clientWidth", "get");
  width.mockReturnValue(1000);

  ghost.place(view);
  expect(host.style.insetInlineStart).toBe("200px");

  document.dir = "rtl";
  ghost.place(view);
  document.dir = "";
  expect(host.dir).toBe("rtl");
  expect(host.style.insetInlineStart).toBe("200px");

  view.getBoundingClientRect = () => ({ left: 0, right: 744 }) as DOMRect;
  document.dir = "rtl";
  ghost.place(view);
  document.dir = "";
  width.mockRestore();
  expect(host.style.insetInlineStart).toBe("256px");
});

it("asks in the bubble what waits for a yes", () => {
  find(".ghost").click();
  expect(root.querySelector(".bubble .press")).toBeNull();
  ghost.held(true);
  const show = find(".bubble .press");
  expect(show.textContent).toBe("<show>");
  ghost.held(true);
  expect(find(".bubble .press")).toBe(show);
  show.click();
  expect(allow).toHaveBeenCalledOnce();
  expect(bubble().hidden).toBe(true);
});

it("hides the dashboard behind the reason, with a way back", () => {
  const app = document.querySelector<HTMLElement>("home-assistant")!;
  const back = vi.fn();
  ghost.cover("elsewhere", back);
  expect(find(".cover").hidden).toBe(false);
  expect(find(".cover p").textContent).toBe("<elsewhere>");
  expect(find(".cover svg").dataset.mood).toBe("looking");
  expect(find(".ghost").hidden).toBe(true);
  expect(app.style.display).toBe("none");
  find(".cover .press").click();
  expect(back).toHaveBeenCalledOnce();

  ghost.cover("end_closed");
  expect(root.querySelector(".cover .press")).toBeNull();
  ghost.uncover();
  expect(find(".cover").hidden).toBe(true);
  expect(find(".ghost").hidden).toBe(false);
  expect(app.style.display).toBe("");
});
