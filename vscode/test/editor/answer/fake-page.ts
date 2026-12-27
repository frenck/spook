import assert from "node:assert/strict";

import { pageScript } from "../page-script.ts";

export type Node = InstanceType<typeof Element>;

// Enough of a page for a tab with an answer: what is in it, and where the focus
// is.
let focused: Node | undefined;
export const focus = () => focused;

class Element {
  children: (Node | string)[] = [];
  parent?: Node;
  attributes = new Map<string, string>();
  // What is kept here becomes text, so a target of 0 is still one.
  dataset: Record<string, string> = new Proxy(
    {},
    { set: (all, name, value) => Reflect.set(all, name, String(value)) },
  );
  hidden = false;
  className = "";
  title = "";
  value = "";
  tag: string;
  id: string;
  // The names in className, like a page keeps them.
  classList = {
    toggle: (name: string, on: boolean) => {
      const names = this.className.split(" ").filter((one) => one !== name);
      this.className = [...names, ...(on ? [name] : [])].join(" ").trim();
    },
  };
  listeners = new Map<string, (event: object) => void>();
  constructor(tag: string, id = "") {
    this.tag = tag;
    this.id = id;
  }
  get textContent(): string {
    return this.children
      .map((child) => (typeof child === "string" ? child : child.textContent))
      .join("");
  }
  set textContent(text: string) {
    this.children = [text];
  }
  append(...children: (Node | string)[]) {
    for (const child of children)
      if (typeof child !== "string") child.parent = this;
    this.children.push(...children);
  }
  // What leaves the page takes the focus with it, also when it comes back.
  replaceChildren(...children: Node[]) {
    if (focused && focused !== this && this.contains(focused))
      focused = undefined;
    for (const child of this.children)
      if (typeof child !== "string") child.parent = undefined;
    this.children = [];
    this.append(...children);
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  addEventListener(name: string, run: (event: object) => void) {
    this.listeners.set(name, run);
  }
  closest(selector: string): Node | null {
    const found = selector === "[hidden]" ? this.hidden : this.tag === selector;
    return found ? this : (this.parent?.closest(selector) ?? null);
  }
  all(tag: string): Node[] {
    return this.children.flatMap((child) =>
      typeof child === "string"
        ? []
        : [
            ...(tag === "*" || child.tag === tag ? [child] : []),
            ...child.all(tag),
          ],
    );
  }
  contains(node?: Node): boolean {
    return !!node && (node === this || this.contains(node.parent));
  }
  focus() {
    focused = this;
  }
}

// What stands still in the page, as elements.
function bodyOf(html: string) {
  const body = new Element("body");
  let inside = body;
  const still = html.slice(html.indexOf("<main"), html.indexOf("<script"));
  for (const [, closes, tag, attributes, text] of still.matchAll(
    /<(\/?)([a-z][a-z0-9]*)([^>]*)>|([^<]+)/g,
  )) {
    if (text !== undefined) {
      if (text.trim()) inside.append(text.trim());
      continue;
    }
    if (closes) {
      inside = inside.parent!;
      continue;
    }
    const made = new Element(tag);
    for (const [, name, value] of attributes.matchAll(/([a-z-]+)="([^"]*)"/g)) {
      if (name === "id") made.id = value;
      else if (name === "class") made.className = value;
      else if (name.startsWith("data-")) made.dataset[name.slice(5)] = value;
      else made.setAttribute(name, value);
    }
    made.hidden = /\shidden$/.test(attributes);
    inside.append(made);
    inside = made;
  }
  return body;
}

export function fakePage(html: string) {
  const body = bodyOf(html);
  const get = (id: string) => {
    const found = body.all("*").find((node) => node.id === id);
    if (!found) throw new Error("There is no " + id);
    return found;
  };

  focused = undefined;
  let inFront = true;
  const sent: unknown[] = [];
  let click!: (event: { target: Node }) => void;
  const receivers: ((event: { data: unknown }) => void)[] = [];
  const window = {
    scrollY: 0,
    scrollTo: (_: number, y: number) => (window.scrollY = y),
    addEventListener: (_: string, run: (typeof receivers)[number]) =>
      receivers.push(run),
  };
  new Function("acquireVsCodeApi", "document", "window", pageScript(html))(
    () => ({ postMessage: (message: unknown) => sent.push(message) }),
    {
      getElementById: get,
      createElement: (tag: string) => new Element(tag),
      querySelectorAll: (tag: string) => body.all(tag),
      querySelector: (name: string) =>
        body
          .all("*")
          .find(({ className }) =>
            className.split(" ").includes(name.replace(/^\./, "")),
          ),
      addEventListener: (_: string, run: typeof click) => (click = run),
      hasFocus: () => inFront,
      get activeElement() {
        return focused;
      },
    },
    window,
  );
  return {
    sent,
    leave: () => (inFront = false),
    get,
    buttons: () => get("answer").all("button"),
    press: (target: Node) => click({ target }),
    receive: (data: object) => {
      for (const run of receivers) run({ data: structuredClone(data) });
    },
    scroll: (y?: number) => (window.scrollY = y ?? window.scrollY),
    // The buttons that stand out. There is never more than one in sight.
    main: () =>
      body
        .all("button")
        .filter((button) => button.className.split(" ").includes("primary"))
        .map(({ id }) => id),
  };
}

// The home gets another name while the focus is on a button of the answer.
export function assertHomeChangesInPlace(
  page: Pick<ReturnType<typeof fakePage>, "buttons" | "get"> & {
    show(change?: object): void;
  },
) {
  page.show();
  const [button] = page.buttons();
  button?.focus();
  const before = focused;
  page.show({ home: "<Cabin>", focus: false });
  assert.equal(page.get("home-name").textContent, "<Cabin>");
  assert.equal(focused, before);
}
