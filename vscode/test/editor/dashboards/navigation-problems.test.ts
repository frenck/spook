import assert from "node:assert/strict";
import test from "node:test";

import { navigationProblems } from "../../../src/editor/dashboards/navigation-problems.ts";

test("a local missing navigation path can be fixed without touching quotes, slash, query or fragment", () => {
  const text = `views:
  - title: 🍳
    path: kitchen
    subview: true
    back_path: '/rooms/kitchne/?a=1#popup' # comment
    cards:
      - type: button
        tap_action:
          action: navigate
          navigation_path: /rooms/kitchen
`.replaceAll("\n", "\r\n");
  const problems = navigationProblems(text, "rooms", () =>
    assert.fail("local route"),
  );
  assert.equal(problems.length, 1);
  const [{ code, start, end, replacement }] = problems;
  assert.equal(code, "dashboard.missing_view");
  assert.equal(text.slice(start, end), "/rooms/kitchne");
  assert.equal(replacement, "/rooms/kitchen");
  const fixed = text.slice(0, start) + replacement + text.slice(end);
  assert.equal(fixed, text.replace("kitchne", "kitchen"));
  assert.deepEqual(navigationProblems(fixed, "rooms"), []);
});

test("check each known target once and avoid proposing equally close paths", () => {
  const text = `views:
  - cards:
      - type: area
        navigation_path: /rooms/hal
      - type: button
        tap_action: {action: navigate, navigation_path: /rooms/downstairs}
      - type: area
        navigation_path: /rooms/hall
      - type: area
        navigation_path: /missing/hal
`;
  const calls: string[] = [];
  const problems = navigationProblems(text, "source", (id) => {
    calls.push(id);
    return id === "rooms" ? "views: [{path: hall}, {path: hat}]" : undefined;
  });
  assert.deepEqual(calls, ["rooms", "missing"]);
  assert.deepEqual(
    problems.map(({ start, end, replacement }) => [
      text.slice(start, end),
      replacement,
    ]),
    [
      ["/rooms/hal", undefined],
      ["/rooms/downstairs", undefined],
    ],
  );
  assert.deepEqual(navigationProblems(text, "source"), []);
});

test("duplicate path declarations are ambiguous, not missing views or safe suggestions", () => {
  const text = `views:
  - path: 'hall'
    subview: true
    back_path: /rooms/hall
  - path: "hall"
    subview: true
    back_path: /rooms/hal`;
  const problems = navigationProblems(text, "rooms");
  assert.deepEqual(
    problems.map(({ start, end, code, replacement }) => [
      text.slice(start, end),
      code,
      replacement,
    ]),
    [
      ["hall", "dashboard.duplicate_path", undefined],
      ["hall", "dashboard.duplicate_path", undefined],
      ["/rooms/hal", "dashboard.missing_view", undefined],
    ],
  );
});

test("unknown, generated, tagged or incomplete destinations cannot prove a missing path", () => {
  const text = "views: [{subview: true, back_path: /rooms/kitchne}]";
  for (const other of [
    "",
    "views: [",
    "views: []",
    "views: !include rooms.yaml",
    "strategy: {}\nviews: [{path: kitchen}]",
    "views: [{path: kitchen}, {strategy: {}}]",
    "views: [{type: custom:layout, path: kitchen}]",
    "views: [{type: unknown, path: kitchen}]",
    "views: [{path: '{{ room }}'}]",
    "views: [{path: !secret room}]",
    "views: [{path: ' 0 '}]",
    "views: [{path: 'caf%C3%A9'}]",
    "views: [{path: '../other'}]",
    "views: [{path: !!str kitchen}]",
    "views: [{path: &room kitchen}, {path: *room}]",
    "views: [{<<: {path: kitchen}}]",
  ])
    assert.deepEqual(
      navigationProblems(text, "source", () => other),
      [],
      other,
    );
});

test("only literal links to named views trigger a lookup", () => {
  for (const path of [
    "/rooms",
    "/rooms/",
    "/rooms/0",
    "/rooms/09",
    "/rooms/0x1",
    "/rooms/1e0",
    "/rooms/1.0",
    "/rooms/hal//",
    "/rooms/hal/further",
    "/rooms/%2Fhall",
    "/rooms/%2E%2E",
    "/rooms/%2e%2e/hall",
    "/rooms/caf%C3",
    "/rooms/%ZZ",
    "/rooms/hal?q=%zz",
    "/rooms/../hall",
    "/rooms/default_view",
    "/rooms/hass-unused-entities",
    "/rooms/{{ room }}",
    "/rooms/hal?x={{ query }}",
    "//rooms/hal",
    "https://host/rooms/hal",
  ]) {
    const text = `views: [{subview: true, back_path: '${path}'}]`;
    assert.deepEqual(
      navigationProblems(text, "source", () => assert.fail(path)),
      [],
    );
  }
  const text = `views:
  - back_path: /rooms/hal
    cards:
      - type: custom:button
        tap_action: {action: navigate, navigation_path: /rooms/hal}
      - type: button
        tap_action:
          action: perform-action
          data: {navigation_path: /rooms/hal}
`;
  assert.deepEqual(
    navigationProblems(text, "source", () => assert.fail("not a link")),
    [],
  );
});

test("escaped query data stays intact while the named view is corrected", () => {
  const text =
    "views: [{path: kitchen, subview: true, back_path: '/rooms/kitchne/?go=%2Fr%23x#panel'}]";
  const [problem] = navigationProblems(text, "rooms");
  assert.equal(problem.replacement, "/rooms/kitchen");
  assert.equal(text.slice(problem.start, problem.end), "/rooms/kitchne");
  assert.deepEqual(navigationProblems(text, "/rooms"), []);
});

test("resolve percent-encoded view segments against literal declarations", () => {
  for (const path of ["/rooms/%68all", "/rooms/caf%C3%A9"]) {
    const text = `views: [{subview: true, back_path: '${path}'}]`;
    const calls: string[] = [];
    assert.deepEqual(
      navigationProblems(text, "source", (id) => {
        calls.push(id);
        return "views: [{path: hall}, {path: café}]";
      }),
      [],
    );
    assert.deepEqual(calls, ["rooms"]);
  }
});

test("correct an encoded typo over the original URL span and preserve the suffix", () => {
  const text =
    "views: [{path: café, subview: true, back_path: '/rooms/caf%C3%A8/?a=1#test'}]";
  const problems = navigationProblems(text, "rooms");
  assert.equal(problems.length, 1);
  const [{ code, start, end, replacement }] = problems;
  assert.equal(code, "dashboard.missing_view");
  assert.equal(text.slice(start, end), "/rooms/caf%C3%A8");
  assert.equal(replacement, "/rooms/caf%C3%A9");
  const fixed = text.slice(0, start) + replacement + text.slice(end);
  assert.equal(fixed, text.replace("%A8", "%A9"));
  assert.deepEqual(navigationProblems(fixed, "rooms"), []);
});
