import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { welcomeHtml } from "../../src/connection/welcome-html.ts";
import { pageScript } from "../editor/page-script.ts";

const html = (place: Parameters<typeof welcomeHtml>[3]) =>
  welcomeHtml("nonce", "source", (name) => name, place);

// Just enough of a page for its script: elements by id, in their order.
function page() {
  const source = html("desktop");
  const nodes = new Map<string, any>();
  const posted: string[] = [];
  let focused: unknown;
  let inFront = true;
  function node(id: string) {
    const attributes: Record<string, unknown> = {};
    return {
      id,
      hidden: false,
      textContent: "",
      dataset: {},
      attributes,
      classList: { add() {}, toggle() {} },
      setAttribute: (name: string, value: unknown) =>
        void (attributes[name] = value),
      replaceChildren() {},
      append() {},
      focus() {
        focused = this;
      },
      // The views only differ in which buttons they hold.
      contains: (other: { id?: string } | undefined) =>
        !!other?.id && inside(id).includes(other.id),
      querySelector: () =>
        inside(id)
          .map((name) => nodes.get(name))
          .find(({ hidden }) => !hidden),
    };
  }
  function inside(id: string) {
    const start = source.indexOf(`<div id="${id}"`);
    const end = id === "start" ? source.indexOf('<div id="home"') : undefined;
    return [...source.slice(start, end).matchAll(/<button id="(\w+)"/g)].map(
      ([, name]) => name,
    );
  }
  for (const [, id] of source.matchAll(/<\w+[^>]* id="(\w+)"/g))
    nodes.set(id, node(id));
  nodes.get("home").hidden = true;
  nodes.get("tryAgain").hidden = true;

  const heading = node("heading");
  const main = { hidden: true };
  let receive!: (event: { data: unknown }) => void;
  runInNewContext(pageScript(source), {
    acquireVsCodeApi: () => ({ postMessage: (id: string) => posted.push(id) }),
    document: {
      hasFocus: () => inFront,
      get activeElement() {
        return focused;
      },
      body: node("body"),
      getElementById: (id: string) => nodes.get(id),
      createElement: node,
      querySelector: (tag: string) => (tag === "main" ? main : heading),
      querySelectorAll: () =>
        [...nodes.values()].filter(({ id }) =>
          source.includes(`<button id="${id}"`),
        ),
    },
    window: {
      addEventListener(_: string, handler: typeof receive) {
        receive = handler;
      },
    },
  });
  return {
    main,
    heading,
    posted,
    get: (id: string) => nodes.get(id),
    send: (data: object) => receive({ data }),
    focus: (id?: string) => (focused = id && nodes.get(id)),
    focused: () => (focused as { id: string } | undefined)?.id,
    leave: () => (inFront = false),
  };
}

const connected = {
  view: "home",
  title: "Connected to My Home",
  detail: "2 automations",
  away: false,
  offers: ["openAutomation", "openScript"],
};
const start = { view: "start", title: "Welcome", detail: "", away: false };

test("the page shows nothing until it knows whether there is a home", () => {
  const h = page();
  assert.deepEqual(h.posted, ["ready"]);
  assert.equal(h.main.hidden, true);
  h.send(connected);
  assert.equal(h.main.hidden, false);
  assert.equal(h.get("start").hidden, true);
  assert.equal(h.get("home").hidden, false);
  assert.equal(h.heading.textContent, "Connected to My Home");
  assert.equal(h.get("openScript").hidden, false);
  assert.equal(h.get("openDashboard").hidden, true);
});

test("focus follows only when its own button goes away", () => {
  const h = page();
  h.send(start);
  h.focus("connect");
  h.send(connected);
  assert.equal(h.focused(), "openAutomation");

  // A drop keeps every button where it is, and says that they wait.
  h.send({
    ...connected,
    title: "Reconnecting",
    away: true,
    offers: undefined,
  });
  assert.equal(h.focused(), "openAutomation");
  assert.equal(h.get("openAutomation").attributes["aria-disabled"], true);
  assert.equal(h.get("openDashboard").hidden, true);
  assert.equal(h.get("tryAgain").hidden, false);

  h.send(start);
  assert.equal(h.focused(), "connect");

  h.focus("star");
  h.send(connected);
  assert.equal(h.focused(), "star");
});

test("a page that is not in front never takes the focus", () => {
  const h = page();
  h.send(start);
  h.focus("connect");
  h.leave();
  h.send(connected);
  assert.equal(h.focused(), "connect");
});

test("homes that were found come before the button that asks for an address", () => {
  const source = html("desktop");
  assert.ok(source.indexOf('id="nearby"') < source.indexOf('id="connect"'));
  assert.ok(source.indexOf('id="looking"') < source.indexOf('id="connect"'));
  assert.match(source, /administrator account and Spook in Home Assistant/);
});

test("each place only offers what works there", () => {
  assert.match(html("desktop"), /id="openWorkspace"/);
  assert.match(html("desktop"), /configuration files it shares/);
  for (const place of ["web", "studio"] as const) {
    assert.doesNotMatch(html(place), /<button id="openWorkspace"/);
    assert.doesNotMatch(html(place), /Samba|your home shares/);
  }
  assert.match(html("web"), /in this browser.*HTTPS/);
  assert.match(html("studio"), /Studio Code Server/);
});

test("the ghost waves once, and not at all with reduced motion", () => {
  for (const mode of ["dark", "light"]) {
    const image = readFileSync(
      new URL(`../../media/happy-${mode}.gif`, import.meta.url),
    );
    assert.equal(image.toString("latin1", 0, 6), "GIF89a");
    // Only this extension makes a GIF start over.
    assert.equal(image.indexOf("NETSCAPE2.0"), -1);
  }
  const source = html("desktop");
  assert.match(source, /prefers-reduced-motion:reduce/);
  assert.match(
    source,
    /\.vscode-reduce-motion \.mascot \.moving\{display:none/,
  );
  // He is not there next to bad news.
  assert.match(source, /\.away \.mascot\{visibility:hidden\}/);
});
