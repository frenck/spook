import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Look } from "../../src/draft-preview/look";

const select = vi.fn();
const cardTapped = vi.fn();
const animate = vi.fn(() => ({ cancel: vi.fn() }));

let look: Look;
let root: HTMLElement & { lovelace: { editMode: boolean }; config: object };
let card: HTMLElement;
let header: HTMLElement;

const add = <Props extends object>(
  parent: ParentNode & Node,
  tag: string,
  props?: Props,
) => {
  const element = Object.assign(document.createElement(tag), props);
  parent.append(element);
  return element;
};

/** The look listens on the window for good, like on the page. One is enough. */
const only = new Look((path) => select(path));

beforeEach(() => {
  look = only;
  const config = { type: "button" };
  root = add(document.body, "hui-root", {
    config: { views: [{ cards: [{ type: "markdown" }, config] }] },
    lovelace: { editMode: false },
  });
  const inside = root.attachShadow({ mode: "open" });
  header = add(inside, "div", { className: "header" });
  const view = add(inside, "div", { id: "view" });
  card = add(view, "hui-card", { config });
  card.addEventListener("click", cardTapped);
  card.addEventListener("keydown", cardTapped);
  card.animate = animate as never;
  card.scrollIntoView = vi.fn();
});

afterEach(() => {
  document.body.replaceChildren();
  vi.clearAllMocks();
});

const send = (target: Element, event: Event) => target.dispatchEvent(event);
const options = { bubbles: true, composed: true, cancelable: true };
const mouse = (type: string) => new MouseEvent(type, options);
const key = (name: string, more: KeyboardEventInit = {}) =>
  new KeyboardEvent("keydown", { ...options, key: name, ...more });

describe("while nobody edits", () => {
  it("a tap selects the card and never gets to it", () => {
    const event = mouse("click");
    send(card, event);
    expect(select).toHaveBeenCalledWith(["views", 0, "cards", 1]);
    expect(cardTapped).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it("a hold or a drag does not start, and selects nothing", () => {
    for (const name of ["pointerdown", "mousedown", "contextmenu", "input"]) {
      const event = mouse(name);
      send(card, event);
      expect(event.defaultPrevented, name).toBe(true);
    }
    expect(select).not.toHaveBeenCalled();
  });

  it("a finger still scrolls", () => {
    const event = mouse("touchstart");
    send(card, event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("Enter and Space select, and the keyboard still gets around", () => {
    send(card, key("Enter"));
    send(card, key(" "));
    expect(select).toHaveBeenCalledTimes(2);
    send(card, key("ArrowRight"));
    send(card, key("5"));
    expect(cardTapped).not.toHaveBeenCalled();

    send(card, key("Tab"));
    send(card, key("Escape"));
    send(card, key("r", { ctrlKey: true }));
    expect(cardTapped).toHaveBeenCalledTimes(3);
    expect(select).toHaveBeenCalledTimes(2);
  });

  it("the button on a card that waits can be pressed", () => {
    const part = add(card, "spook-draft-part");
    const pressed = vi.fn();
    const button = add(part, "button", { onclick: pressed });
    send(button, mouse("click"));
    expect(pressed).toHaveBeenCalledOnce();
    const enter = key("Enter");
    send(button, enter);
    expect(enter.defaultPrevented).toBe(false);

    // Also through the plate, and only that button.
    look.place();
    const plate = root.shadowRoot!.querySelector<HTMLElement>("[aria-hidden]")!;
    document.elementFromPoint = () => button;
    plate.click();
    expect(pressed).toHaveBeenCalledTimes(2);
    expect(select).not.toHaveBeenCalled();
    send(add(card, "button"), mouse("click"));
    expect(select).toHaveBeenCalledOnce();
  });

  it("leaves the toolbar alone", () => {
    const tapped = vi.fn();
    header.addEventListener("click", tapped);
    send(header, mouse("click"));
    expect(tapped).toHaveBeenCalledOnce();
    expect(select).not.toHaveBeenCalled();
  });

  it("a plate over the cards goes away for editing", () => {
    const plate = () => root.shadowRoot!.querySelector("[aria-hidden]");
    look.place();
    expect(plate()).not.toBeNull();
    root.lovelace.editMode = true;
    look.place();
    expect(plate()).toBeNull();
  });
});

it("editing works as in Home Assistant, and shows the YAML next to it", () => {
  root.lovelace.editMode = true;
  send(card, mouse("click"));
  expect(cardTapped).toHaveBeenCalledOnce();
  expect(select).toHaveBeenCalledWith(["views", 0, "cards", 1]);
});

it("puts a line around the card, and only scrolls for a cursor that moved", () => {
  expect(look.outline(["views", 0, "cards", 1], false)).toBe(true);
  expect(animate).toHaveBeenCalledOnce();
  expect(card.scrollIntoView).not.toHaveBeenCalled();
  expect(look.outline(["views", 0, "cards", 1], true)).toBe(true);
  expect(card.scrollIntoView).toHaveBeenCalledOnce();

  // A whole view is nothing to point at, and one that is not there yet is
  // worth another try.
  expect(look.outline(["views", 0], true)).toBe(true);
  expect(look.outline(["views", 0, "cards", 9], true)).toBe(false);
  expect(animate).toHaveBeenCalledTimes(2);
});

it("puts the line on what has a box, in place of the inline thing around it", () => {
  card.style.display = "inline";
  add(card, "style");
  const custom = add(card, "probe-card");
  custom.style.display = "inline";
  const inside = custom.attachShadow({ mode: "open" });
  add(inside, "div").style.display = "none";
  const box = add(inside, "div");
  box.style.display = "block";
  const lined = vi.fn(() => ({ cancel: vi.fn() }));
  box.animate = lined as never;

  expect(look.outline(["views", 0, "cards", 1], false)).toBe(true);
  expect(lined).toHaveBeenCalledOnce();
  expect(animate).not.toHaveBeenCalled();
});
