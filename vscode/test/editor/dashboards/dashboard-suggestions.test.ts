import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import {
  describe,
  suggestions,
} from "../../../src/editor/completion/suggestions.ts";
import {
  dashboards,
  themes,
} from "../../../src/editor/dashboards/dashboard-data.ts";
import { dashboardRoutes } from "../../../src/editor/dashboards/dashboard-routes.ts";
import { dashboardSuggestions } from "../../../src/editor/dashboards/dashboard-suggestions.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

test("theme cards use only literal primary colors supplied by the home", () => {
  assert.deepEqual(
    themes({
      themes: {
        "Ayu 👻": {
          modes: {
            light: { "primary-color": "#995e09" },
            dark: { "primary-color": "#e6b450" },
          },
        },
        Legacy: { "primary-color": "#abc" },
        Custom: { "primary-color": "url(https://example.com)" },
        "bad\nname": {},
        bad: null,
      },
    }),
    [
      {
        name: "Ayu 👻",
        modes: ["light", "dark"],
        colors: [
          { label: "Light", color: "#995e09" },
          { label: "Dark", color: "#e6b450" },
        ],
      },
      {
        name: "Legacy",
        modes: [],
        colors: [{ label: "Primary", color: "#abc" }],
      },
      { name: "Custom", modes: [], colors: [] },
    ],
  );
});

test("theme suggestions preserve YAML quoting and cache only within a connection", async () => {
  let calls = 0;
  const data = homeData({
    async request<T>(type: string) {
      assert.equal(type, "frontend/get_themes");
      calls++;
      return { themes: { "Sam's 👻": {} } } as T;
    },
  });
  for (const quote of ["", "'", '"']) {
    const [item] = await suggestions(data, { kind: "theme" }, quote);
    assert.equal(
      parse("theme: " + quote + item.insertText + quote).theme,
      "Sam's 👻",
    );
  }
  assert.equal(calls, 1);
  assert.deepEqual(themes({ themes: null }), []);
});

test("local YAML themes keep their colors, quoting and provenance offline or after a failed lookup", async () => {
  const context = {
    kind: "theme",
    themes: themes({ themes: { "Sam's sky": { "primary-color": "#123" } } }),
  } as const;
  const offline = await dashboardSuggestions(undefined, context, "'");
  assert.equal(offline[0].insertText, "Sam''s sky");
  assert.equal(offline[0].detail, "Local YAML");
  assert.equal(offline[0].card?.value, "Local YAML");
  assert.match(offline[0].card?.description ?? "", /different version loaded/);
  assert.deepEqual(offline[0].card?.colors, [
    { label: "Primary", color: "#123" },
  ]);
  const unavailable = homeData({
    async request() {
      throw new Error("offline");
    },
  });
  assert.deepEqual(
    await dashboardSuggestions(unavailable, context, "'"),
    offline,
  );
  assert.deepEqual(
    await dashboardSuggestions(unavailable, context, "", "Unknown"),
    [],
  );
});

test("local themes override only exact names and a matching hover needs no remote lookup", async () => {
  const context = {
    kind: "theme",
    themes: themes({
      themes: { Sky: { modes: { dark: { "primary-color": "#abc" } } } },
    }),
  } as const;
  const calls: string[] = [];
  const data = homeData({
    async request<T>(type: string) {
      calls.push(type);
      return {
        themes: {
          Sky: { "primary-color": "#fff" },
          sky: { "primary-color": "#def" },
        },
      } as T;
    },
  });
  const local = await describe(data, context, "Sky");
  assert.deepEqual(calls, []);
  assert.equal(local?.card?.value, "Local YAML · dark");
  assert.deepEqual(local?.card?.colors, [{ label: "Dark", color: "#abc" }]);
  const items = await suggestions(data, context, "");
  assert.deepEqual(
    items.map((item) => [item.label, item.detail]),
    [
      ["Sky", "Local YAML · dark"],
      ["sky", "Loaded in Home Assistant"],
    ],
  );
  assert.deepEqual(items[0].card, local?.card);
  const loaded = await describe(data, context, "sky");
  assert.equal(loaded?.card?.value, "Loaded in Home Assistant");
  assert.deepEqual(loaded?.card?.colors, [{ label: "Primary", color: "#def" }]);
  assert.deepEqual(calls, ["frontend/get_themes"]);
});

test("navigation matches unsaved views first, and ignores malformed dashboard paths", async () => {
  const roots = [
    { url_path: "map", mode: "storage", title: "Map" },
    { url_path: "yaml-home", mode: "yaml" },
    { url_path: "//bad" },
    { url_path: "../home" },
  ];
  assert.deepEqual(
    dashboards(roots).map((d) => d.editable),
    [true, false],
  );
  const data = homeData({
    async request<T>(type: string) {
      assert.equal(type, "lovelace/dashboards/list");
      return roots as T;
    },
  });
  const routes = dashboardRoutes(
    "views: [{title: Kitchen, path: cook}]",
    "home",
  );
  const context = { kind: "navigation", routes } as const;
  const items = await suggestions(data, context, "");
  assert.deepEqual(
    items.map((item) => item.label),
    ["/home/cook", "/map", "/yaml-home"],
  );
  assert.equal(items[0].displayName, "Kitchen");
  const entry = await describe(data, context, "/home/cook?foo=1");
  assert.equal(entry?.detail, "Kitchen");
  assert.equal(
    (await describe(data, context, "/home/%63ook/?q=1"))?.detail,
    "Kitchen",
  );
  const offline = homeData({
    async request() {
      throw Error("offline");
    },
  });
  assert.equal((await suggestions(offline, context, "")).length, 1);
});

test("an empty dashboard value never describes the first suggestion", async () => {
  const data = homeData({
    async request() {
      assert.fail("empty hovers should stay local");
    },
  });
  assert.equal(await describe(data, { kind: "theme" }, ""), undefined);
  const routes = dashboardRoutes("views: [{title: Hall}]", "home");
  assert.equal(
    await describe(data, { kind: "navigation", routes }, ""),
    undefined,
  );
});

test("local dashboard roots and views are searchable offline and take priority over matching live roots", async () => {
  const routes = [
    { path: "/my-home", title: "Local home", start: 0, end: 1 },
    ...dashboardRoutes("views: [{title: Kitchen, path: cook}]", "my-home"),
  ];
  const context = { kind: "navigation", routes } as const;
  const offline = await dashboardSuggestions(undefined, context, "");
  assert.deepEqual(
    offline.map((i) => [i.label, i.filterText, i.card?.value]),
    [
      ["/my-home", "/my-home Local home", "Dashboard"],
      ["/my-home/cook", "/my-home/cook Kitchen", "View"],
    ],
  );
  assert.equal(
    (
      await dashboardSuggestions(
        undefined,
        context,
        "",
        "/my-home/cook?x=1#popup",
      )
    )[0]?.card?.title,
    "Kitchen",
  );
  let calls = 0;
  const data = homeData({
    async request<T>() {
      calls++;
      return [
        { url_path: "my-home", title: "Remote home" },
        { url_path: "other", title: "Other" },
      ] as T;
    },
  });
  assert.equal(
    (await describe(data, context, "/my-home"))?.detail,
    "Local home",
  );
  assert.equal(calls, 0);
  assert.deepEqual(
    (await suggestions(data, context, "")).map((i) => i.detail),
    ["Local home", "Kitchen", "Other"],
  );
  assert.equal(calls, 1);
});

test("saved views supplement navigation, except for dashboards replaced by local editors", async () => {
  const calls: string[] = [];
  const data = homeData(
    {
      async request<T>(type: string) {
        calls.push(type);
        if (type === "lovelace/dashboards/list")
          return [{ url_path: "open", title: "Open" }] as T;
        return [
          { path: "/open/deleted", title: "Old" },
          { path: "/empty/deleted", title: "Removed" },
          { path: "/opened/room", title: "Saved room" },
        ] as T;
      },
    },
    ["dashboard.routes"],
  );
  const context = {
    kind: "navigation",
    routes: dashboardRoutes("views: [{path: draft, title: Draft}]", "open"),
    overrides: new Set(["/empty"]),
  } as const;
  assert.equal(await describe(data, context, "/empty/deleted"), undefined);
  assert.equal(await describe(data, context, "/open/deleted"), undefined);
  assert.deepEqual(calls, []);
  assert.equal(
    (await describe(data, context, "/opened/room/?x=1#popup"))?.card?.title,
    "Saved room",
  );
  assert.deepEqual(calls, ["spook/editor/dashboard_routes"]);
  const items = await suggestions(data, context, "");
  assert.deepEqual(
    items.map((i) => i.filterText),
    ["/open/draft Draft", "/open Open", "/opened/room Saved room"],
  );
  assert.deepEqual(calls, [
    "spook/editor/dashboard_routes",
    "lovelace/dashboards/list",
  ]);
});

test("saved route failures preserve both open views and dashboard roots", async () => {
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "lovelace/dashboards/list")
          return [{ url_path: "live" }] as T;
        throw new Error("offline");
      },
    },
    ["dashboard.routes"],
  );
  const routes = dashboardRoutes("views: [{path: room}]", "draft");
  const items = await suggestions(data, { kind: "navigation", routes }, "");
  assert.deepEqual(
    items.map((i) => i.label),
    ["/draft/room", "/live"],
  );
});
