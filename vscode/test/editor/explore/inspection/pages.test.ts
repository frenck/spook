import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";

import { knowSavedHomes } from "../../../../src/connection/home-name.ts";
import type { Remote } from "../../../../src/connection/session.ts";
import {
  inventory,
  type Leaf,
} from "../../../../src/editor/explore/tree/inventory.ts";
import { targetRegistry } from "../../../../src/editor/targets/target-registry.ts";
import { useDutch } from "../../../dutch.ts";
import { livePages, window } from "../quick-pick-host.ts";

const leaf: Leaf = {
  id: "sensor.battery",
  name: "Battery <script>bad()</script>",
  kind: "entity",
  search: "",
  labels: [],
  deviceName: "Hallway climate",
  areaName: "Hallway",
};
function host(request?: () => Promise<unknown>) {
  const subscriptions: Array<(event: unknown) => void> = [];
  const filters: unknown[] = [];
  let stopped = 0;
  const remote = {
    home: "https://one.example/",
    address: "https://one.example/",
    name: "<Home>",
    client: {
      request,
      subscribe: async (
        type: string,
        params: unknown,
        event: (event: unknown) => void,
      ) => {
        assert.equal(type, "subscribe_entities");
        filters.push(params);
        subscriptions.push(event);
        return () => {
          stopped++;
        };
      },
    },
  } as unknown as Remote;
  function panel(type: string) {
    const messages: {
      history?: { start: number; end: number; items: { state: string }[] };
      watched?: boolean;
      hasState?: boolean;
      usage?: { kind: string }[];
      editable?: boolean;
      status: string;
      offline?: boolean;
      unavailable?: boolean;
      values: string[];
      rows: string[][];
    }[] = [];
    let dispose!: () => void;
    let change!: () => void;
    let send!: (action: unknown) => void;
    return {
      type,
      title: "",
      messages,
      visible: true,
      reveals: 0,
      reveal() {
        this.reveals++;
      },
      disposed: false,
      dispose() {
        this.disposed = true;
        dispose();
      },
      onDidDispose(fn: () => void) {
        dispose = fn;
      },
      onDidChangeViewState(fn: () => void) {
        change = fn;
      },
      hide() {
        this.visible = false;
        change();
      },
      send: (action: unknown) => send(action),
      webview: {
        html: "",
        onDidReceiveMessage(fn: typeof send) {
          send = fn;
        },
        postMessage(msg: (typeof messages)[number]) {
          messages.push(msg);
        },
      },
    };
  }
  const panels: ReturnType<typeof panel>[] = [];
  window.createWebviewPanel = (type: string) => {
    const item = panel(type);
    panels.push(item);
    return item;
  };
  const picked: string[] = [];
  const links: string[] = [];
  const noop = async () => {};
  let watched = false;
  const listeners = new Set<() => void>();
  let connected: Remote | undefined = remote;
  const pages = livePages(
    () => connected,
    {
      definition: noop,
      reveal: noop,
      folders: () => false,
      local: noop,
      runs: noop,
    },
    async (home, kind, id) => {
      assert.equal(home, connected);
      links.push(kind + "/" + id);
    },
    async (id) => picked.push(id),
    noop,
    {
      watched: () => watched,
      watchChanges(listener) {
        listeners.add(listener);
        return {
          dispose() {
            listeners.delete(listener);
          },
        };
      },
      toggle: noop,
      graph: noop,
      device: noop,
    },
  );
  return {
    connect(address?: string, away?: string) {
      connected = address ? { ...remote, home: address } : undefined;
      pages.changeHome(connected, away);
    },
    pages,
    remote,
    panels,
    subscriptions,
    filters,
    picked,
    links,
    stopped: () => stopped,
    listeners,
    toggle() {
      watched = !watched;
      for (const listener of listeners) listener();
    },
  };
}

test("entity tab uses scoped updates, renders inline history and attributes and drops hidden or disconnected listeners", async () => {
  const { pages, remote, panels, subscriptions, filters, picked, stopped } =
    host();
  pages.entity(remote, leaf);
  pages.entity(remote, leaf);
  const [tab] = panels;
  assert.equal(tab.reveals, 1);
  assert.match(tab.webview.html, /class="location">Hallway</);
  assert.match(tab.webview.html, /base-uri 'none'/);
  assert.match(tab.webview.html, /form-action 'none'/);
  assert.match(tab.webview.html, /default-src 'none'/);
  assert.doesNotMatch(tab.webview.html, /<script>bad|<Home>/);
  tab.send("ready");
  assert.deepEqual(filters, [{ entity_ids: [leaf.id] }]);
  subscriptions[0]({
    a: { [leaf.id]: { s: "85", a: { unit_of_measurement: "%" } } },
  });
  subscriptions[0]({ c: { [leaf.id]: { "+": { s: "86" } } } });
  await wait(140);
  const msg = tab.messages.at(-1)!;
  assert.equal(msg.status, "Live");
  assert.deepEqual(msg.values, ["86 %"]);
  assert.deepEqual(msg.rows[0], ["Device", "Hallway climate"]);
  tab.send("copy");
  assert.equal(picked[0], leaf.id);
  assert.match(tab.webview.html, /id="attributes"/);
  assert.match(tab.webview.html, /id="chart"/);
  assert.match(tab.webview.html, /Used in/);
  assert.doesNotMatch(tab.webview.html, /More actions|Inspect attributes/);
  tab.hide();
  assert.equal(stopped(), 1);
  pages.changeHome({ ...remote, home: "https://two.example/" });
  assert.ok(tab.disposed);
  tab.send("copy");
  assert.equal(picked.length, 1);
});
test("device tabs expose only their own members and never subscribe with empty filters", async () => {
  const { pages, remote, panels, subscriptions, filters, stopped, picked } =
    host();
  pages.device(remote, { id: "empty", name: "Empty" }, []);
  panels[0].send("ready");
  panels[0].send("copy");
  assert.deepEqual(picked, ["empty"]);
  assert.equal(subscriptions.length, 0);
  pages.device(
    remote,
    {
      id: "device",
      name: "Climate",
      areaName: "Bedroom",
      floorName: "<Upper>",
    },
    [leaf, { ...leaf, id: "sensor.dead", disabled: true }],
  );
  const tab = panels[1];
  tab.send("ready");
  assert.deepEqual(filters, [{ entity_ids: [leaf.id] }]);
  assert.match(tab.webview.html, /&lt;Upper&gt; › Bedroom/);
  tab.send(8);
  tab.send("sensor.bad");
  assert.equal(panels.length, 2);
  tab.send(0);
  assert.equal(panels[2].type, "spook.entityDetails");
  pages.dispose();
  await Promise.resolve();
  assert.equal(stopped(), 1);
  assert.ok(panels.every((p) => p.disposed));
});

test("device rows use the home's class, state and explicit icons in one batch", async () => {
  const { memberIcons } =
    await import("../../../../src/editor/explore/inspection/member-icons.ts");
  const { domainIcons } =
    await import("../../../../src/editor/icons/icon-catalog.ts");
  const batches: string[][] = [];
  const messages: unknown[] = [];
  const update = memberIcons(
    {
      domainIcon: domainIcons({
        async request<T>() {
          return {
            resources: {
              sensor: { _: { default: "mdi:eye" } },
              binary_sensor: {
                door: {
                  default: "mdi:door-closed",
                  state: { on: "mdi:door-open" },
                },
              },
            },
          } as T;
        },
      }),
      icons: async (names) => {
        batches.push(names);
        return new Map(
          names.map((name) => [
            name,
            name === "custom:test" ? "<script>" : "M1 1Z",
          ]),
        );
      },
    },
    (icons) => messages.push(icons),
  );
  const rows = ["temperature", "humidity", "battery", "door", "test"].map(
    (deviceClass, i) => {
      const id = (i === 3 ? "binary_sensor." : "sensor.") + deviceClass;
      return {
        ...leaf,
        id,
        entity: {
          id,
          state: "on",
          deviceClass,
          icon: i === 4 ? "custom:test" : undefined,
        },
      };
    },
  );
  await update(rows);
  await update(rows);
  assert.deepEqual(batches, [
    [
      "mdi:thermometer",
      "mdi:water-percent",
      "mdi:battery",
      "mdi:door-open",
      "custom:test",
    ],
  ]);
  assert.equal(messages.length, 1);
  assert.equal((messages[0] as unknown[])[4], undefined);
  rows[2].entity.state = "86";
  rows[3].entity.state = "off";
  await update(rows);
  assert.equal(batches[1][2], "mdi:battery-90");
  assert.equal(batches[1][3], "mdi:door-closed");
});

test("quiet live history rolls forward locally and stops when hidden", async (t) => {
  const now = Date.parse("2026-01-02T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  let requests = 0;
  const { pages, remote, panels, subscriptions } = host(async () => {
    requests++;
    return {
      [leaf.id]: [
        { s: "90", lu: now / 1000 - 10800 },
        { s: "85", lu: now / 1000 - 10780 },
      ],
    };
  });
  pages.entity(remote, leaf);
  const [tab] = panels;
  tab.send("ready");
  await wait(0);
  subscriptions[0]({ a: { [leaf.id]: { s: "85" } } });
  t.mock.timers.tick(100);
  const initialRequests = requests;
  const initialMessages = tab.messages.length;
  t.mock.timers.tick(59_899);
  assert.equal(tab.messages.length, initialMessages);
  t.mock.timers.tick(1);
  const history = tab.messages.at(-1)?.history;
  assert.equal(history?.end, now + 60_000);
  assert.equal(history.start, history.end - 3 * 3_600_000);
  assert.deepEqual(
    history.items.map((item) => item.state),
    ["85"],
  );
  t.mock.timers.tick(60_000);
  assert.equal(tab.messages.at(-1)?.history?.end, now + 120_000);
  assert.equal(requests, initialRequests);
  tab.hide();
  t.mock.timers.tick(60_000);
  assert.equal(tab.messages.length, initialMessages + 2);
  pages.dispose();
});

test("Used in keeps the header live and sends accumulated history only on return", async (t) => {
  const now = Date.parse("2026-01-02T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  const { pages, remote, panels, subscriptions } = host(async () => ({
    [leaf.id]: [{ s: "90", lu: now / 1000 - 20 }],
  }));
  pages.entity(remote, leaf);
  const [tab] = panels;
  tab.send("ready-usage");
  await wait(0);
  const [event] = subscriptions;
  event({ a: { [leaf.id]: { s: "85" } } });
  t.mock.timers.tick(100);
  assert.deepEqual(tab.messages.at(-1)?.values, ["85"]);
  assert.ok(tab.messages.every((msg) => !msg.history && !msg.rows));
  tab.send("overview-tab");
  const history = () =>
    tab.messages.at(-1)?.history?.items.map((item) => item.state);
  assert.deepEqual(history(), ["90", "85"]);
  tab.send("usage-tab");
  const count = tab.messages.length;
  event({ c: { [leaf.id]: { "+": { s: "86" } } } });
  t.mock.timers.tick(60_000);
  assert.equal(tab.messages.length, count + 1);
  assert.deepEqual(tab.messages.at(-1)?.values, ["86"]);
  assert.equal(history(), undefined);
  tab.send("overview-tab");
  tab.send("overview-tab");
  assert.equal(tab.messages.length, count + 2);
  assert.deepEqual(history(), ["90", "85", "86"]);
  assert.ok(tab.messages.at(-1)?.rows.length);
  pages.dispose();
});

test("history keeps rapid transitions during and after a Recorder request without duplicating overlaps", async () => {
  let resolve!: (value: unknown) => void;
  const recorder = new Promise<unknown>((done) => {
    resolve = done;
  });
  const { pages, remote, panels, subscriptions } = host(() => recorder);
  pages.entity(remote, leaf);
  const [tab] = panels;
  tab.send("ready");
  const [event] = subscriptions;
  const start = Math.floor(Date.now() / 1000) - 10;
  event({ a: { [leaf.id]: { s: "85", lc: start } } });
  function change(s: string, delta: number) {
    event({ c: { [leaf.id]: { "+": { s, lc: start + delta } } } });
  }
  change("86", 1);
  change("85", 2);
  change("87", 3);
  change("85", 4);
  resolve({
    [leaf.id]: [
      { s: "85", lu: start },
      { s: "86", lu: start + 1 },
    ],
  });
  await wait(0);
  // What uses the entity answers on the same page, in its own time.
  const states = () =>
    tab.messages
      .filter((message) => message.history)
      .at(-1)
      ?.history?.items.map((item) => item.state);
  assert.deepEqual(states(), ["85", "86", "85", "87", "85"]);
  change("86", 5);
  change("85", 6);
  await wait(140);
  assert.deepEqual(states(), ["85", "86", "85", "87", "85", "86", "85"]);
  pages.dispose();
});

test("an open device follows registry changes and rejects events from its old members", async () => {
  const { pages, remote, panels, subscriptions, filters, stopped } = host();
  const id = "climate";
  pages.device(remote, { id, name: "Old climate" }, [{ ...leaf, device: id }]);
  const [tab] = panels;
  tab.send("ready");
  await Promise.resolve();
  const catalog = inventory(
    targetRegistry({
      floors: [{ id: "upper", name: "Upper" }],
      areas: [{ id: "office", name: "Office", floor_id: "upper" }],
      devices: [{ id, name: "New climate", area_id: "office" }],
      entities: [{ id: "sensor.new", name: "New reading", device_id: id }],
      labels: [],
    }),
    [],
  );
  pages.refresh(catalog);
  assert.equal(stopped(), 1);
  assert.equal(tab.title, "New climate");
  assert.match(tab.webview.html, /Upper › Office/);
  assert.match(tab.webview.html, /New reading/);
  assert.doesNotMatch(tab.webview.html, /sensor.battery/);
  tab.send("ready");
  pages.refresh(catalog);
  assert.deepEqual(filters, [
    { entity_ids: [leaf.id] },
    { entity_ids: ["sensor.new"] },
  ]);
  subscriptions[1]({ a: { "sensor.new": { s: "22" } } });
  subscriptions[0]({ a: { [leaf.id]: { s: "85" } } });
  await wait(140);
  assert.deepEqual(tab.messages.at(-1)?.values, ["22"]);
  pages.device(remote, { id, name: "Renamed" }, []);
  assert.equal(tab.reveals, 1);
  assert.equal(tab.title, "Renamed");
  assert.match(tab.webview.html, /No entities registered/);
  assert.equal(stopped(), 2);
  tab.send("ready");
  assert.equal(filters.length, 2);
  pages.dispose();
});

test("Manage helper follows live ownership and ignores stale actions", async () => {
  const { pages, remote, panels, subscriptions, links } = host();
  const id = "input_number.hall";
  pages.entity(remote, { ...leaf, id, source: "helper" });
  const [tab] = panels;
  assert.match(tab.webview.html, /Manage helper/);
  tab.send("ready");
  tab.send("helper");
  assert.deepEqual(links, []);
  subscriptions[0]({ a: { [id]: { s: "12", a: { editable: true } } } });
  await wait(140);
  assert.equal(tab.messages.at(-1)?.editable, true);
  tab.send("helper");
  assert.deepEqual(links, ["helper/" + id]);
  subscriptions[0]({ c: { [id]: { "+": { a: { editable: false } } } } });
  tab.send("helper");
  assert.equal(links.length, 1);
  pages.dispose();
});

test("Used in resolves configured and default document icons in row order", async () => {
  const { usageIcons } =
    await import("../../../../src/editor/explore/inspection/member-icons.ts");
  const items = (["automation", "dashboard", "scene", "script"] as const).map(
    (kind) => ({
      kind,
      ref: { kind, id: kind === "dashboard" ? "house" : kind + ".test" },
      label: kind,
    }),
  );
  const batches: string[][] = [];
  const data = {
    entities: async () => [
      { id: "automation.test", state: "off" },
      { id: "scene.test", icon: "mdi:moon", state: "unknown" },
    ],
    dashboard: {
      dashboards: async () => [
        {
          path: "/house",
          icon: "mdi:home-assistant",
          title: "House",
          editable: true,
        },
      ],
    },
    icons: async (names: string[]) => {
      batches.push(names);
      return new Map(names.map((name, i) => [name, "M" + i + " 1Z"]));
    },
  };
  const shapes = await usageIcons(data, items, () => true);
  assert.deepEqual(batches, [["mdi:robot-off", "mdi:moon", "mdi:script-text"]]);
  assert.deepEqual(
    shapes?.map((shape) => (shape === "logo" ? shape : shape?.path)),
    ["M0 1Z", "logo", "M1 1Z", "M2 1Z"],
  );
  assert.equal(await usageIcons(data, items, () => false), undefined);
  assert.equal(batches.length, 1);
});

test("tree watch changes update visible inspectors, and Copy state requires a reading", async () => {
  const h = host();
  h.pages.entity(h.remote, leaf);
  const [tab] = h.panels;
  assert.match(tab.webview.html, /id="copy-state" disabled/);
  tab.send("ready");
  assert.equal(tab.messages.at(-1)?.hasState, false);
  h.subscriptions[0]({ a: { [leaf.id]: { s: "5" } } });
  h.toggle();
  assert.equal(tab.messages.at(-1)?.watched, true);
  assert.equal(tab.messages.at(-1)?.hasState, true);
  h.subscriptions[0]({ r: [leaf.id] });
  h.toggle();
  assert.equal(tab.messages.at(-1)?.watched, false);
  assert.equal(tab.messages.at(-1)?.hasState, false);
  tab.dispose();
  assert.equal(h.listeners.size, 0);
});
test("usage rows translate kinds while preserving document identities", async (t) => {
  useDutch(t);
  const h = host(async () => ({
    files: [
      {
        kind: "automation",
        id: "automation.test",
        key: "home",
        revision: "r",
        config: { triggers: [{ trigger: "state", entity_id: leaf.id }] },
      },
    ],
    truncated: false,
  }));
  Object.assign(h.remote.client, {
    result: { capabilities: ["editor.search"] },
  });
  h.pages.entity(h.remote, leaf);
  const [tab] = h.panels;
  tab.send("usage");
  await wait(0);
  assert.equal(
    tab.messages.find((m) => m.usage)?.usage?.[0]?.kind,
    "automatisering",
  );
  tab.dispose();
});
test("unchanged custom icon names retry missing and expired drawings", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100 });
  const { memberIcons } =
    await import("../../../../src/editor/explore/inspection/member-icons.ts");
  let reads = 0;
  const results: unknown[] = [];
  const update = memberIcons(
    {
      domainIcon: async () => "custom:test",
      icons: async () =>
        new Map([
          ["custom:test", ++reads === 1 ? undefined : "M" + reads + " 1Z"],
        ]),
    },
    (icons) => results.push(icons),
  );
  await update([leaf]);
  t.mock.timers.tick(4999);
  await update([leaf]);
  assert.equal(reads, 1);
  t.mock.timers.tick(1);
  await update([leaf]);
  t.mock.timers.tick(29999);
  await update([leaf]);
  assert.equal(reads, 2);
  t.mock.timers.tick(1);
  await update([leaf]);
  assert.equal(reads, 3);
  assert.notDeepEqual(results[1], results[2]);
});

test("a lost connection keeps an entity page with its time and resumes in place", async (t) => {
  const now = Date.parse("2026-01-02T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  const home = "https://one.example/";
  const h = host(async () => ({ [leaf.id]: [{ s: "85", lu: now / 1000 }] }));
  h.pages.entity(h.remote, leaf);
  const [tab] = h.panels;
  tab.send("ready");
  await wait(0);
  h.subscriptions[0]({ a: { [leaf.id]: { s: "85" } } });
  t.mock.timers.tick(100);
  const { html } = tab.webview;

  h.connect(undefined, home);
  assert.ok(!tab.disposed);
  assert.match(tab.messages.at(-1)!.status, /^Disconnected · States from .*\d/);
  assert.equal(tab.messages.at(-1)?.offline, true);
  assert.deepEqual(tab.messages.at(-1)?.values, ["85"]);
  tab.send("home");
  tab.send("copy");
  assert.deepEqual(h.links, [], "asking the home waits");
  assert.deepEqual(h.picked, [leaf.id], "copying does not");

  // Hiding and showing the page while offline loses nothing.
  t.mock.timers.tick(60_000);
  tab.hide();
  tab.visible = true;
  tab.send("ready");
  const offline = tab.messages.at(-1)!;
  assert.deepEqual(offline.values, ["85"]);
  assert.equal(offline.history?.end, now + 100, "the chart ends at the drop");

  h.connect(home);
  assert.match(tab.messages.at(-1)!.status, /^Connecting… · States from/);
  h.subscriptions[1]({ a: { [leaf.id]: { s: "90" } } });
  t.mock.timers.tick(100);
  assert.equal(tab.messages.at(-1)?.status, "Live");
  assert.deepEqual(tab.messages.at(-1)?.values, ["90"]);
  assert.equal(tab.webview.html, html, "the page itself never reloads");
  tab.send("home");
  assert.deepEqual(h.links, ["entity/" + leaf.id]);
  h.pages.dispose();
});

test("signing out closes entity pages at once, also when the home was offline", () => {
  for (const offline of [false, true]) {
    const h = host();
    h.pages.entity(h.remote, leaf);
    if (offline) h.connect(undefined, "https://one.example/");
    assert.ok(!h.panels[0].disposed);
    h.connect();
    assert.ok(h.panels[0].disposed);
  }
});

test("an entity that is not loaded yet after a restart keeps its page", () => {
  const h = host();
  h.pages.entity(h.remote, leaf);
  const [tab] = h.panels;
  tab.send("ready");
  const catalog = (entities: { id: string; name: string }[]) =>
    inventory(
      targetRegistry({
        floors: [],
        areas: [],
        devices: [],
        labels: [],
        entities,
      }),
      [],
    );
  h.pages.refresh(catalog([]));
  assert.ok(!tab.disposed);
  assert.match(tab.messages.at(-1)!.status, /no longer knows sensor\.battery/);
  h.pages.refresh(catalog([{ id: leaf.id, name: "Battery" }]));
  tab.send("ready");
  assert.equal(tab.messages.at(-1)?.status, "Connecting…");
  h.pages.dispose();
});

test("an open entity page follows the name of the home", (t) => {
  t.after(() => knowSavedHomes([]));
  const { pages, remote, panels, subscriptions } = host();
  pages.entity(remote, leaf);
  const [tab] = panels;
  tab.send("ready");
  const { html } = tab.webview;
  knowSavedHomes([{ home: remote.home, chosenName: "<Cabin>" }]);
  const last = tab.messages.at(-1) as unknown as { home: string };
  assert.equal(last.home, "<Cabin>");
  assert.equal(tab.webview.html, html);
  assert.equal(tab.reveals, 0);
  assert.equal(subscriptions.length, 1);
});
