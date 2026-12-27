import assert from "node:assert/strict";
import test from "node:test";

import {
  originsIn,
  type OutsideAccess,
  outsideTexts,
} from "../../../../src/editor/dashboards/live-preview/outside.ts";

const all = (card: object): OutsideAccess[] => [...outsideTexts(card)];
const waits = (card: object) =>
  all(card)
    .filter((found) => found.waits)
    .map(({ text }) => text);

test("an address that loads by itself waits, a plain link does not", () => {
  for (const image of [
    "https://example.com/a.png",
    "//example.com/a.png",
    " HTTP://example.com",
    "https:\\\\example.com/a.png",
    "ht\ttps://example.com/a.png",
    "\u0001https://example.com/a.png",
    "https:/example.com/a.png",
    "https:example.com/a.png",
    "/\\example.com/a.png",
    "\\\\example.com/a.png",
    "javascript:alert(1)",
    "data:text/html,<img src=x>",
  ])
    assert.deepEqual(waits({ type: "picture", image }), [image]);
  for (const content of [
    "![x](https://example.com/a.png)",
    "![x][y]\n\n[y]: //example.com/a.png",
    '<img src="https://example.com/a.png">',
    '<source srcset="/local/a.png, https://example.com/a.png">',
    '<img src="&#104;ttps&colon;&sol;/example.com/a.png">',
    '<img src="https&#x3a;//example.com/a.png">',
    "<div style='background: url(//example.com/a.png)'>",
    "<div style='background: u\\72l(//example.com/a.png)'>",
    '<link rel="stylesheet" href="//example.com/a.css">',
    '<svg><image href="https://example.com/a.png" /></svg>',
    '<video poster="//example.com/a.png">',
  ])
    assert.deepEqual(waits({ type: "markdown", content }), [content]);
  const style = "@import '//example.com/a.css';";
  assert.deepEqual(waits({ type: "tile", card_mod: { style } }), [style]);

  assert.deepEqual(
    waits({
      type: "markdown",
      content: "Read [this](https://example.com) or https://example.com",
      image: "/local/a.png",
      note: "Note: 50% // or so",
      tap_action: { action: "url", url_path: "https://example.com" },
    }),
    [],
  );
  assert.deepEqual(waits({ type: "weblink", url: "https://a.example" }), []);
});

test("an address of the home that is no picture can start something", () => {
  for (const image of [
    "/api/webhook/open",
    "/%61pi/webhook/open",
    "/local/../api/webhook/open",
    "/api//webhook/open",
    "/api/image/../webhook/open",
    "/api/mystrom?single=x",
    "api\\webhook\\open",
  ])
    assert.deepEqual(waits({ type: "picture", image }), [image]);
  const content = "<img src='/api/webhook/open'>";
  assert.deepEqual(waits({ type: "markdown", content }), [content]);
  for (const image of [
    "/api/image/serve/a/512x512",
    "/api/camera_proxy/camera.hall?token=a",
    "/local/api/a.png",
    "/hacsfiles/a/b.png",
  ])
    assert.deepEqual(waits({ type: "picture", image }), []);
});

test("code counts in the options of a custom card, and nowhere else", () => {
  const code = "[[[ return states ]]]";
  const custom = "custom:button-card";
  assert.deepEqual(waits({ type: custom, name: code }), [code]);
  assert.deepEqual(waits({ type: custom, styles: { card: [code] } }), [code]);
  assert.deepEqual(waits({ type: "markdown", content: code }), []);
  assert.deepEqual(waits({ type: custom, name: "Lamp" }), []);
  for (const text of [
    "`+fetch(1)+`",
    "<b onclick=go()>",
    "$ex vars.x",
    "{{ 'https://a.example' }}",
  ])
    assert.deepEqual(waits({ type: custom, name: text }), [text]);
  // A tap does nothing here. What a card makes of the text first, does.
  const tap = { url_path: "${ go() }" };
  assert.deepEqual(waits({ type: custom, tap }), ["${ go() }"]);
});

test("an option that is code without looking like it waits as well", () => {
  const code = "fetch('x')";
  for (const card of [
    { type: "custom:config-template-card", variables: { A: code } },
    { type: "custom:config-template-card", variables: [code] },
    { type: "custom:config-template-card", staticVariables: { A: code } },
    { type: "custom:apexcharts-card", series: [{ data_generator: code }] },
    { type: "custom:flex-table-card", columns: [{ modify: code }] },
    { type: "custom:plotly-graph", entities: [{ filters: [{ map_y: code }] }] },
    { type: "custom:streamline-card", variables_javascript: { a: code } },
  ])
    assert.deepEqual(waits(card), [code], card.type);
  assert.deepEqual(
    waits({ type: "custom:button-card", variables: { color: "red" } }),
    [],
  );
  assert.deepEqual(
    [
      ...outsideTexts({ A: code }, "dashboard", "config_template_card_vars"),
    ].map((found) => found.waits),
    [true],
  );
});

test("the same text in another option, or another card, is another one", () => {
  const code = "[[[ go() ]]]";
  const key = (card: object) =>
    all(card).find(({ text }) => text === code)!.key;
  const cards = [
    { type: "custom:button-card", name: code },
    { type: "custom:button-card", label: code },
    { type: "custom:other-card", name: code },
    { type: "custom:other-card", card: { type: "tile", name: code } },
    { type: "custom:button-card", card: { type: "tile", name: code } },
    { type: "custom:button-card", extra: { type: "tile", name: code } },
  ];
  assert.equal(new Set(cards.map(key)).size, cards.length);
  const [first] = cards;
  assert.equal(key({ type: "grid", cards: [first] }), key(first));
});

test("what can put an address together is known, without waiting", () => {
  for (const card of [
    { type: "markdown", content: "{{ states('sensor.a') }}" },
    { type: "markdown", content: "<b>Hi</b>" },
    { type: "custom:webcam", host: "example.com" },
  ])
    assert.deepEqual(
      all(card)
        .filter(({ key }) => !key.startsWith("custom:webcam.type"))
        .map((found) => found.waits),
      [false],
    );
  assert.deepEqual(all({ type: "markdown", content: "Just words" }), []);
});

test("the addresses of the saved dashboard, without what is behind them", () => {
  assert.deepEqual(
    originsIn(
      "![a](https://me:secret@a.example:8443/x.png?token=1) url(http://b.example) wss://c.example/live https://[[name]].local/x",
    ),
    ["https://a.example:8443", "http://b.example", "wss://c.example"],
  );
});
