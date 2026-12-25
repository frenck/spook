import assert from "node:assert/strict";
import test from "node:test";

import { whyPage } from "../../../src/editor/why/page.ts";
import { useDutch } from "../../dutch.ts";
import { fakePage, focus, type Node } from "../answer/fake-page.ts";

function page() {
  const h = fakePage(whyPage("Home"));
  return { ...h, show: (more = {}) => h.receive({ ...view, ...more }) };
}

const view = {
  home: "Home",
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
  assert.equal(focus(), h.get("heading"));

  h.press(name);
  h.press(line);
  assert.deepEqual(h.sent.slice(1), [
    { target: 0, version: 1, scroll: 0 },
    { target: 1, version: 1, scroll: 0 },
  ]);
});

test("the focus only moves when somebody went on, or lost where they were", () => {
  const h = page();
  h.show({ focus: false });
  assert.equal(focus(), undefined);

  h.get("again").focus();
  h.show({ version: 2, focus: false });
  assert.equal(focus(), h.get("again"), "asked again, and still there");

  const [name] = h.buttons();
  name.focus();
  h.show({ version: 2, focus: false, status: "Disconnected" });
  assert.equal(focus(), name, "the same answer is not drawn again");
  h.show({ version: 3, focus: false });
  assert.equal(focus(), h.get("heading"));
});

test("Back goes to what somebody left from, as far down as they were", () => {
  const h = page();
  h.show();
  h.scroll(240);
  h.press(h.buttons()[1]);
  assert.deepEqual(h.sent.at(-1), { target: 1, version: 1, scroll: 240 });

  h.show({ version: 2, rows: [], back: true });
  h.scroll(0);
  h.get("back").focus();
  h.show({ version: 3, focus: false, left: { target: 1, scroll: 240 } });
  assert.equal(focus(), h.buttons()[1]);
  assert.equal(h.scroll(), 240);

  h.show({ version: 4, focus: false, left: { action: "time", scroll: 12 } });
  assert.equal(focus(), h.get("time"));
  assert.equal(h.scroll(), 12);

  // It is not there any more, so the answer starts at its top.
  h.show({
    version: 5,
    focus: false,
    rows: [],
    left: { target: 1, scroll: 240 },
  });
  assert.equal(focus(), h.get("heading"));
  assert.equal(h.scroll(), 0);
});

test("Back in a tab that is not in front takes the focus from nobody", () => {
  const h = page();
  h.leave();
  h.show({ focus: false, left: { target: 1, scroll: 240 } });
  assert.equal(focus(), undefined);
  assert.equal(h.scroll(), 240);
});

test("the one main button follows what there is to do", () => {
  const h = page();
  assert.deepEqual(h.main(), []);
  h.show({ main: "again" });
  assert.deepEqual(h.main(), ["again"]);
  h.show({ main: "" });
  assert.deepEqual(h.main(), []);
  assert.equal(h.get("again").hidden, false, "it stays where it is");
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
  assert.deepEqual(h.sent.slice(1), [{ action: "back", scroll: 0 }]);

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
