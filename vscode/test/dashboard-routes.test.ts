import assert from "node:assert/strict";
import test from "node:test";
import {
  dashboardLinks,
  dashboardRoutes,
} from "../src/editor/dashboard-routes.ts";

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
