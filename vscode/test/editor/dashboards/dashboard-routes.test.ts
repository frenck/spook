import assert from "node:assert/strict";
import test from "node:test";
import {
  dashboardLinks,
  dashboardRoutes,
  savedViewPath,
} from "../../../src/editor/dashboards/dashboard-routes.ts";

test("route declarations use explicit paths and original view indexes", () => {
  const source = `views:
  - title: "🌙 Home"
    path: 'start'
  - title: Lights
    subview: true
  - path: café
  - cards: []
`.replaceAll("\n", "\r\n");
  assert.deepEqual(
    dashboardRoutes(source, "my-home").map(({ path, title, start, end }) => [
      path,
      title,
      source.slice(start, end),
    ]),
    [
      ["/my-home/start", "🌙 Home", "'start'"],
      ["/my-home/1", "Lights", "Lights"],
      ["/my-home/café", "café", "café"],
      ["/my-home/3", "View 4", "cards"],
    ],
  );
});

test("avoid ambiguous, generated, dynamic and unsafe destinations", () => {
  const source = `views:
  - path: '1'
  - title: Conflict
  - path: same
  - path: same
  - path: '../escape'
  - path: 'https://other'
  - path: '{{ variable }}'
  - strategy: {type: generated}
  - path: hass-unused-entities
  - path: &target safe
  - path: *target
`;
  assert.deepEqual(
    dashboardRoutes(source, "house").map((item) => item.path),
    ["/house/safe"],
  );
  assert.deepEqual(dashboardRoutes(source, "//host"), []);
  assert.deepEqual(dashboardRoutes("strategy: {}\n" + source, "house"), []);
  assert.deepEqual(dashboardRoutes("views: [{path: a, path: b}]", "house"), []);
});

test("recognize only actual navigation targets, including subview links with a fragment", () => {
  const source = `views:
  - sections:
      - cards:
          - type: button
            tap_action:
              action: navigate
              navigation_path: '/house/hall?x=1#popup'
            hold_action:
              action: perform-action
              data: {action: navigate, navigation_path: /house/fake}
          - type: area
            navigation_path: /house/2
          - type: area
            navigation_path: /house/overridden
            tap_action: {action: none}
          - type: custom:test
            options: {action: navigate, navigation_path: /house/ignore}
`;
  assert.deepEqual(
    dashboardLinks(source).map(({ path, start, end }) => [
      path,
      source.slice(start, end),
    ]),
    [
      ["/house/hall", "'/house/hall?x=1#popup'"],
      ["/house/2", "/house/2"],
    ],
  );
});

test("reject remote URLs, relative paths and templated routes", () => {
  for (const path of [
    "https://host/name",
    "other/page",
    "//host",
    "/house/../escape",
    "/house/%2e%2e",
    "/house/{{ name }}",
    "#popup",
  ]) {
    const source = `views: [{cards: [{type: button, tap_action: {action: navigate, navigation_path: '${path}'}}]}]`;
    assert.deepEqual(dashboardLinks(source), [], path);
  }
});

test("follow a subview's back path but skip unused back paths on ordinary views", () => {
  const text =
    "views: [{back_path: /unused}, {subview: true, back_path: /house/home}]";
  assert.deepEqual(
    dashboardLinks(text).map(({ path }) => path),
    ["/house/home"],
  );
});

test("open the enclosing saved view from a dash, indentation or nested card", () => {
  const saved = "views: [{path: café}, {path: home}]";
  const text = `title: 🌙
views:
  - path: home
  -
    path: café
    sections:
      - cards:
          - type: button
            entity: light.kitchen
`.replaceAll("\n", "\r\n");
  for (const token of [
    "  -\r\n",
    "-\r\n",
    "café",
    "sections",
    "light.kitchen",
  ]) {
    assert.equal(
      savedViewPath(text, text.indexOf(token), saved, "my-home"),
      "/my-home/café",
      token,
    );
  }
  assert.equal(savedViewPath(text, 0, saved, "my-home"), undefined);
  assert.equal(savedViewPath(text, text.length, saved, "my-home"), undefined);
});

test("reject missing, unsafe or ambiguous view paths in either version", () => {
  const valid = "views: [{path: home}]";
  for (const other of [
    "views: [{path: other}]",
    "views: [{path: home}, {path: home}]",
    "views: [{path: home, strategy: {}}]",
    "views: [{path: home}, {path: home, strategy: {}}]",
    "views: [{path: home}",
  ]) {
    assert.equal(savedViewPath(valid, 10, other, "house"), undefined);
    assert.equal(savedViewPath(other, 10, valid, "house"), undefined);
  }
  const clash = "views: [{path: '1'}, {title: Hall}]";
  for (const offset of [11, 25])
    assert.equal(savedViewPath(clash, offset, clash, "house"), undefined);
  assert.equal(savedViewPath(valid, 10, valid, "//host"), undefined);
});

test("only follow index routes for the same saved view at the same index", () => {
  const saved = "views: [{title: Hall}, {title: Room}]";
  const draft = "views:\n  - title: Changed\n  - title: Room";
  assert.equal(savedViewPath(draft, draft.length, saved, "house"), "/house/1");
  for (const other of [
    "views: [{title: Room}, {title: Hall}]",
    "views: [{title: Hall}, {path: '1'}]",
    "views: [{title: Hall}, {title: Room, cards: []}]",
  ]) {
    assert.equal(savedViewPath(draft, draft.length, other, "house"), undefined);
  }
});
