/**
 * Looking at the dashboard, without touching anything in it.
 *
 * A glass plate lies over the cards while nobody edits. A tap, a hold or a
 * drag ends up on that plate, also over a page inside a card, and scrolling
 * goes on as always. What a keyboard or a screen reader does goes past the
 * plate, so that stops at the view. Either one selects the card, and VS Code
 * shows its YAML.
 */
import { inspectionElements, outline, type Path } from "../inspection-elements";
import { findRoot, viewOf } from "./dashboard";
import { isPartButton } from "./part";

export type { Path };

const isSame = (one: Path, other: Path) =>
  one.length === other.length && one.every((step, at) => step === other[at]);

const targets = () => inspectionElements(document, "dashboard", true);

/** Every element around this one, out of the shadow it is in as well. */
function* around(start: Element | null): Generator<Element> {
  let element: Element | null = start;
  while (element) {
    yield element;
    const parent: Node | null = element.assignedSlot ?? element.parentNode;
    element =
      parent instanceof ShadowRoot
        ? parent.host
        : parent instanceof Element
          ? parent
          : null;
  }
}

/** What is at a place, in whatever shadow. */
const deepest = (x: number, y: number): Element | null => {
  let found = document.elementFromPoint(x, y);
  for (;;) {
    const inside = found?.shadowRoot?.elementFromPoint(x, y);
    if (!inside || inside === found) {
      return found;
    }
    found = inside;
  }
};

export class Look {
  private readonly _plate = document.createElement("div");

  private _outline?: Animation;

  constructor(private readonly _select: (path: Path) => void) {
    this._plate.setAttribute("aria-hidden", "true");
    this._plate.style.cssText = "position:fixed;inset:0;z-index:1";
    this._plate.onclick = (event) => this._tapped(event);

    window.addEventListener("resize", () => this.place());
    for (const name of [
      "click",
      "contextmenu",
      "keydown",
      "keyup",
      "mousedown",
      "pointerdown",
      "touchstart",
      "change",
      "input",
    ]) {
      window.addEventListener(name, (event) => this._stop(event), true);
    }
  }

  /** Puts the plate where the cards are, or takes it away for editing. */
  public place(): void {
    const root = findRoot();
    const view = viewOf(root);
    if (!root?.shadowRoot || !view || root.lovelace?.editMode) {
      this._plate.remove();
      return;
    }
    if (this._plate.parentNode !== root.shadowRoot) {
      root.shadowRoot.append(this._plate);
    }
    const header = root.shadowRoot.querySelector(".header");
    this._plate.style.top = `${header?.getBoundingClientRect().bottom ?? 0}px`;
    this._plate.style.left = `${view.getBoundingClientRect().left}px`;
  }

  private _pathOf(elements: Iterable<EventTarget>): Path | undefined {
    const known = targets();
    for (const element of elements) {
      const path = known.get(element as Element);
      if (path) {
        return path;
      }
    }
    return undefined;
  }

  private _tapped(event: MouseEvent): void {
    this._plate.style.pointerEvents = "none";
    const element = deepest(event.clientX, event.clientY);
    this._plate.style.pointerEvents = "";

    // The button on a card that waits is there to be pressed.
    if (element && isPartButton(element)) {
      (element as HTMLElement).click();
      return;
    }
    const path = this._pathOf(around(element));
    if (path) {
      this._select(path);
    }
  }

  private _stop(event: Event): void {
    const elements = event.composedPath();
    const root = findRoot();
    const view = viewOf(root);
    const [target] = elements;
    const isOurs = target instanceof Element && isPartButton(target);
    if (!view || !elements.includes(view) || isOurs) {
      return;
    }

    // The edit mode of Home Assistant does its own thing with a tap. The YAML
    // of that card shows up next to it.
    if (root?.lovelace?.editMode) {
      const path = event.type === "click" && this._pathOf(elements);
      if (path) {
        this._select(path);
      }
      return;
    }

    if (event instanceof KeyboardEvent) {
      const { key, altKey, ctrlKey, metaKey } = event;
      const isPress = key === "Enter" || key === " ";
      const isInCard = isPress || key.startsWith("Arrow") || key.length === 1;
      if (altKey || ctrlKey || metaKey || !isInCard) {
        return;
      }
    }
    event.stopImmediatePropagation();
    // A finger still scrolls. Only what it lands on does not hear of it.
    if (event.type !== "touchstart") {
      event.preventDefault();
    }

    const isPicked =
      event.type === "click" ||
      (event instanceof KeyboardEvent &&
        event.type === "keydown" &&
        (event.key === "Enter" || event.key === " "));
    const path = isPicked && this._pathOf(elements);
    if (path) {
      this._select(path);
    }
  }

  /** Puts a line around a card. Returns whether it is on screen. */
  public outline(path: Path, reveal: boolean): boolean {
    this._outline?.cancel();
    this._outline = undefined;
    // The whole view, or nothing at all, is nothing to point at.
    if (path.length < 3) {
      return true;
    }
    for (const [element, candidate] of targets()) {
      if (!isSame(path, candidate)) {
        continue;
      }
      this._outline = outline(element);
      if (reveal) {
        element.scrollIntoView({ block: "nearest", behavior: "instant" });
        // Out from under the toolbar, which the browser knows nothing about.
        const over =
          element.getBoundingClientRect().top -
          (viewOf(findRoot())?.getBoundingClientRect().top ?? 0) -
          window.scrollY;
        if (over < 0) {
          window.scrollBy({ top: over, behavior: "instant" });
        }
      }
      return true;
    }
    return false;
  }
}
