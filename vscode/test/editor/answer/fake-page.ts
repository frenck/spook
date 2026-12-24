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
  closest(tag: string): Node | null {
    return this.tag === tag ? this : (this.parent?.closest(tag) ?? null);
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
  const still = html.slice(html.indexOf("<main>"), html.indexOf("<script"));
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
  const sent: unknown[] = [];
  let click!: (event: { target: Node }) => void;
  let receive!: (event: { data: unknown }) => void;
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
      hasFocus: () => true,
      get activeElement() {
        return focused;
      },
    },
    { addEventListener: (_: string, run: typeof receive) => (receive = run) },
  );
  return {
    sent,
    get,
    buttons: () => get("answer").all("button"),
    press: (target: Node) => click({ target }),
    receive: (data: object) => receive({ data: structuredClone(data) }),
  };
}
