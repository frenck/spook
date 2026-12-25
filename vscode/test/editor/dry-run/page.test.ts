import assert from "node:assert/strict";
import test from "node:test";

import { tryPage } from "../../../src/editor/dry-run/page.ts";
import { useDutch } from "../../dutch.ts";
import { fakePage, focus, type Node } from "../answer/fake-page.ts";

const light = {
  key: "state light.hallway",
  label: "Hallway <light>",
  id: "light.hallway",
  input: {
    as: "choice",
    options: [
      { value: "off", label: "Off" },
      { value: "on", label: "On" },
    ],
  },
  value: "off",
  notes: [],
  mark: "",
  back: "Put back Hallway <light>",
};
const lux = {
  key: "state sensor.lux",
  label: "Hallway light level",
  id: "sensor.lux",
  input: { as: "text", unit: "lx" },
  value: "12",
  notes: ["It is like this since 21:00."],
  mark: "",
  back: "Put back Hallway light level",
};
const gone = {
  key: "missing light.gone",
  label: "light.gone",
  id: "light.gone",
  value: "",
  notes: ["Home Assistant does not have this one."],
  mark: "",
  back: "",
};
const view = {
  home: "Home",
  version: 1,
  focus: false,
  heading: "Hallway light on motion",
  question: "What Would This Do Now?",
  ordered: true,
  result: "This would change Hallway light.",
  rows: [
    {
      text: ["Would turn on ", { id: "light.hallway", name: "Hallway" }, "."],
      more: [["It is off now."]],
      rows: [],
      buttons: [
        { label: "Show Line", target: 0, describe: "Show Line: Would" },
      ],
    },
  ],
  notes: [],
  status: "Asked at 21:14",
  about: "With your home as it is at 21:14. Nothing was switched.",
  stale: false,
  hint: false,
  devices: false,
  other: "",
  values: [light, lux, gone],
  really: false,
  asking: false,
  offline: false,
};

function page() {
  const h = fakePage(tryPage("Home"));
  const row = (index: number) => h.get("values").children[index] as Node;
  return {
    ...h,
    show: (more = {}) => h.receive({ ...view, ...more }),
    row,
    input: (index: number) =>
      [...row(index).all("select"), ...row(index).all("input")][0],
    back: (index: number) => row(index).all("button")[0],
    again: () =>
      h
        .get("looked")
        .all("button")
        .find(({ dataset }) => dataset.action === "again")!,
  };
}
const off = (node: Node) => node.getAttribute("aria-disabled");

test("an answer is text, and its values have a name for a screen reader", () => {
  const h = page();
  assert.deepEqual(h.sent, [{ action: "ready" }]);
  h.show();
  assert.equal(h.get("heading").textContent, view.heading);
  assert.equal(h.get("result").textContent, view.result);
  assert.equal(
    h.get("answer").all("div")[0].textContent,
    "Would turn on Hallway.",
  );
  assert.deepEqual(
    h.buttons().map(({ textContent }) => textContent),
    ["Show Line"],
    "a name in this answer is no question of its own",
  );

  assert.equal(h.input(0).tag, "select");
  assert.equal(h.input(0).value, "off");
  const [name] = h.row(0).all("label");
  assert.equal(name.textContent, "Hallway <light>");
  assert.equal((name as { htmlFor?: string }).htmlFor, h.input(0).id);
  const described = h.input(1).getAttribute("aria-describedby")!.split(" ");
  assert.equal(
    h
      .row(1)
      .all("*")
      .filter(({ id }) => described.includes(id))
      .map(({ textContent }) => textContent)
      .join(""),
    "It is like this since 21:00.",
  );
  assert.match(h.row(1).textContent, /lx/);
  assert.equal(h.row(2).all("input").length, 0);
  assert.equal(h.row(2).all("label").length, 0);
});

test("a password is not there to read", () => {
  const h = page();
  h.show({ values: [{ ...lux, input: { as: "password" }, value: "boo" }] });
  assert.equal((h.input(0) as { type?: string }).type, "password");
  assert.doesNotMatch(h.row(0).textContent, /boo/);
});

test("a changed value is told once, and says pretended in words", () => {
  const h = page();
  h.show();
  const input = h.input(0);
  assert.equal(h.back(0).hidden, true);
  input.value = "on";
  input.listeners.get("input")!({});
  input.listeners.get("change")!({});
  input.listeners.get("change")!({});
  assert.deepEqual(h.sent.slice(1), [
    { action: "change", key: light.key, value: "on" },
  ]);

  h.show({
    values: [{ ...light, value: "on", mark: "Pretended" }, lux],
    really: true,
    hint: true,
  });
  assert.match(h.row(0).textContent, /Pretended/);
  assert.equal(h.back(0).hidden, false);
  assert.equal(h.back(0).getAttribute("aria-label"), light.back);
  assert.equal(h.get("really").hidden, false);
  assert.equal(h.get("hint").hidden, false);
  h.press(h.back(0));
  assert.deepEqual(h.sent.at(-1), { action: "back", key: light.key });
});

test("nobody loses their place while a new answer arrives", () => {
  const h = page();
  h.show();
  const input = h.input(1);
  input.focus();
  input.value = "8";
  input.listeners.get("input")!({});
  // Another value in the middle of typing, and one that came before it.
  h.show({ version: 2, values: [gone, light, { ...lux, value: "13" }] });
  assert.equal(h.input(2), input);
  assert.equal(focus(), input);
  assert.equal(input.value, "8", "what somebody types stays");
  assert.equal(h.sent.length, 1);

  // The value they were on is not there any more.
  h.show({ version: 3, values: [light] });
  assert.equal(focus(), h.get("looked-at"));
});

test("Enter asks with what was typed, and not when it cannot", () => {
  const h = page();
  h.show();
  const enter = () => h.input(1).listeners.get("keydown")!({ key: "Enter" });
  h.input(1).value = "8";
  h.input(1).listeners.get("input")!({});
  h.input(1).listeners.get("keydown")!({ key: "a" });
  assert.equal(h.sent.length, 1);
  enter();
  assert.deepEqual(h.sent.slice(1), [
    { action: "change", key: lux.key, value: "8" },
    { action: "again" },
  ]);
  h.show({ asking: true });
  enter();
  assert.equal(h.sent.length, 3);
});

test("a button that goes away takes the focus to what it was about", () => {
  const h = page();
  h.show({
    values: [{ ...light, mark: "Pretended" }],
    really: true,
    devices: true,
    other: "What Changes Compared to Saved?",
  });
  assert.equal(h.get("other").textContent, "What Changes Compared to Saved?");
  h.back(0).focus();
  h.show({ values: [light], really: true, devices: true });
  assert.equal(focus(), h.input(0));
  h.get("really").focus();
  h.show({ values: [light], devices: true });
  assert.equal(focus(), h.get("looked-at"));
  h.get("devices").focus();
  h.show();
  assert.equal(focus(), h.get("heading"));
});

test("without a connection the values can still be put back", () => {
  const h = page();
  h.show({
    offline: true,
    really: true,
    values: [{ ...light, mark: "Pretended" }],
  });
  assert.equal(off(h.again()), "true");
  assert.equal(off(h.buttons()[0]), "true");
  assert.equal(off(h.get("really")), null);
  assert.equal(off(h.back(0)), null);
  h.show({ asking: true });
  assert.equal(off(h.again()), "true");
  assert.equal(off(h.buttons()[0]), null, "the answer from before still works");
});

test("the page is in the language of the editor and lets nothing in", (context) => {
  useDutch(context);
  const html = tryPage("<Home>");
  assert.match(html, /<html lang="nl">/);
  assert.match(html, /default-src 'none'/);
  assert.match(html, /&lt;Home&gt;/);
  assert.doesNotMatch(html, /Ask Again|Values It Looked At|Put Back|Check Any/);
});

test("one main button, and no button of the answer joins it", () => {
  const h = page();
  h.show();
  assert.deepEqual(h.main(), []);
  for (const main of ["devices", "again-with", "again", ""]) {
    h.show({ main });
    assert.deepEqual(h.main(), main ? [main] : []);
  }
});

test("the name of the home changes in place", () => {
  const h = page();
  h.show();
  const [button] = h.buttons();
  button?.focus();
  const focused = focus();
  h.show({ home: "<Cabin>", focus: false });
  assert.equal(h.get("home-name").textContent, "<Cabin>");
  assert.equal(focus(), focused);
});
