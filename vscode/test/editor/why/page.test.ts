import assert from "node:assert/strict";
import test from "node:test";
import { whyPage } from "../../../src/editor/why/page.ts";
import { useDutch } from "../../dutch.ts";
import { pageScript } from "../page-script.ts";

type Node = InstanceType<typeof Element>;

// Enough of a page for this one: what is in it, and where the focus is.
let focused: Node | undefined;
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
  tag: string;
  id: string;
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
  replaceChildren(...children: Node[]) {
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
  closest(tag: string): Node | null {
    return this.tag === tag ? this : (this.parent?.closest(tag) ?? null);
  }
  all(tag: string): Node[] {
    return this.children.flatMap((child) =>
      typeof child === "string"
        ? []
        : [...(child.tag === tag ? [child] : []), ...child.all(tag)],
    );
  }
  contains(node?: Node): boolean {
    return !!node && (node === this || this.contains(node.parent));
  }
  focus() {
    focused = this;
  }
}

function page() {
  const body = new Element("body");
  const nav = new Element("nav");
  const part = (tag: string, id: string, parent = body) => {
    const made = new Element(tag, id);
    parent.append(made);
    return made;
  };
  for (const id of ["back", "again", "time", "other"])
    part("button", id, nav).dataset.action = id;
  body.append(nav);
  for (const id of ["heading", "status", "about", "answer", "notes"])
    part("div", id);
  const ids = new Map(
    [...body.all("div"), ...nav.all("button")].map((node) => [node.id, node]),
  );

  focused = undefined;
  const sent: unknown[] = [];
  let click!: (event: { target: Node }) => void;
  let receive!: (event: { data: unknown }) => void;
  new Function(
    "acquireVsCodeApi",
    "document",
    "window",
    pageScript(whyPage("Home")),
  )(
    () => ({ postMessage: (message: unknown) => sent.push(message) }),
    {
      getElementById: (id: string) => ids.get(id),
      createElement: (tag: string) => new Element(tag),
      querySelectorAll: () => body.all("button"),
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
    get: (id: string) => ids.get(id)!,
    buttons: () => ids.get("answer")!.all("button"),
    press: (target: Node) => click({ target }),
    show: (more: object = {}) =>
      receive({ data: structuredClone({ ...view, ...more }) }),
  };
}

const view = {
  version: 1,
  focus: true,
  heading: "Hallway light is on, since 23:14",
  question: "Why Is This On?",
  ordered: true,
  rows: [
    {
      text: [
        "Turned on by the automation ",
        { id: "automation.a", name: "<b>$& Lighting</b>", target: 0 },
        ".",
      ],
      more: [],
      rows: [],
      buttons: [
        {
          label: "Show Line",
          target: 1,
          describe: "Show Line: Turned on by the automation Lighting.",
        },
      ],
    },
  ],
  notes: ["The recorder keeps 10 days."],
  status: "Asked at 23:40",
  about: "",
  time: "Another Moment…",
  back: false,
  other: false,
  asking: false,
  offline: false,
};

test("an answer is text, with a name for everything that can be chosen", () => {
  const h = page();
  assert.deepEqual(h.sent, [{ action: "ready" }]);
  h.show();
  assert.equal(h.get("answer").children.length, 1);
  assert.equal(h.get("answer").all("ol").length, 1);
  assert.equal(
    h.get("answer").all("div")[0].textContent,
    "Turned on by the automation <b>$& Lighting</b>.",
  );
  const [name, line] = h.buttons();
  assert.equal(name.getAttribute("aria-label"), "<b>$& Lighting</b>, ask why");
  assert.equal(name.title, "automation.a");
  assert.equal(
    line.getAttribute("aria-label"),
    view.rows[0].buttons[0].describe,
  );
  assert.equal(h.get("notes").textContent, "The recorder keeps 10 days.");
  assert.equal(focused, h.get("heading"));

  h.press(name);
  h.press(line);
  assert.deepEqual(h.sent.slice(1), [
    { target: 0, version: 1 },
    { target: 1, version: 1 },
  ]);
});

test("the focus only moves when somebody went on, or lost where they were", () => {
  const h = page();
  h.show({ focus: false });
  assert.equal(focused, undefined);

  h.get("again").focus();
  h.show({ version: 2, focus: false });
  assert.equal(focused, h.get("again"), "asked again, and still there");

  const [name] = h.buttons();
  name.focus();
  h.show({ version: 2, focus: false, status: "Disconnected" });
  assert.equal(focused, name, "the same answer is not drawn again");
  h.show({ version: 3, focus: false });
  assert.equal(focused, h.get("heading"));
});

test("without a connection only the way back works, and buttons stay in reach", () => {
  const h = page();
  h.show({ offline: true, back: true, other: true });
  const off = (node: Node) => node.getAttribute("aria-disabled");
  assert.equal(h.get("back").hidden, false);
  assert.equal(h.get("other").hidden, false);
  assert.equal(off(h.get("back")), null);
  for (const button of [h.get("again"), h.get("time"), ...h.buttons()]) {
    assert.equal(off(button), "true");
    h.press(button);
  }
  h.press(h.get("back"));
  assert.deepEqual(h.sent.slice(1), [{ action: "back" }]);

  h.show({ asking: true });
  assert.equal(off(h.get("again")), "true");
  assert.equal(off(h.buttons()[0]), null, "the answer from before still works");
  h.show();
  assert.equal(off(h.get("again")), null);
});

test("the page is in the language of the editor and lets nothing in", (context) => {
  useDutch(context);
  const html = whyPage("<Home>");
  assert.match(html, /<html lang="nl">/);
  assert.match(html, /default-src 'none'/);
  assert.match(html, /&lt;Home&gt;/);
  assert.match(html, /<div role="status" id="status">/);
  assert.doesNotMatch(html, /Ask Again|Why Did This Not Run/);
});
