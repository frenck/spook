import assert from "node:assert/strict";
import test from "node:test";
import {
  iconReferences,
  iconValues,
  iconPosition,
} from "../../../src/editor/icons/icon-position.ts";
import {
  iconPaths,
  iconImage,
} from "../../../src/editor/icons/icon-drawings.ts";
import {
  iconCatalog,
  domainIcons,
  operationIcons,
  iconChoices,
} from "../../../src/editor/icons/icon-catalog.ts";

test("only literal icon fields are previewed", () => {
  const text = `icon: 'mdi:lamp'
views:
  - icon: mdi:home # mdi:dog
    cards:
      - icon: "{{ 'mdi:alert' }}"
        name: mdi:dog
        content: |
          icon: mdi:alert
      - icon: custom:lamp`.replaceAll("\n", "\r\n");
  assert.deepEqual(
    iconReferences(text).map(({ start, end }) => text.slice(start, end)),
    ["'mdi:lamp'", "mdi:home", "custom:lamp"],
  );
  assert.equal(iconReferences("- icon: mdi:lamp\n".repeat(90)).length, 64);
});

test("editable icon ranges exclude quotes and agree at both cursor boundaries", () => {
  const text = `- "icon": 'mdi:lamp' # keep this
- {'state_icon':"spook:ghost", icon_off: hass:home}
- {"icon":mdi:dog}
- icon_on:
    custom:light`.replaceAll("\n", "\r\n");
  const values = iconValues(text);
  assert.deepEqual(
    values.map(({ name }) => name),
    ["mdi:lamp", "spook:ghost", "hass:home", "mdi:dog", "custom:light"],
  );
  for (const { start, end, name } of values) {
    assert.equal(text.slice(start, end), name);
    for (const cursor of [start, start + 1, end]) {
      assert.deepEqual(iconPosition(text, cursor), {
        start,
        end,
        query: text.slice(start, cursor),
        value: name,
      });
    }
  }
  assert.equal(iconValues("- icon: mdi:lamp\n".repeat(90)).length, 90);
});

test("omit indirect, escaped and ambiguous icon values", () => {
  for (const text of [
    "icon: &lamp mdi:lamp\nicon_on: *lamp",
    "icon: !secret mdi:lamp",
    'icon: "mdi:\\x6camp"',
    "icon: mdi:lamp\n'icon': mdi:fan",
    "icon: 'mdi:lamp",
    "icon: |-\n  mdi:lamp",
  ]) {
    assert.deepEqual(iconValues(text), [], text);
    assert.equal(iconPosition(text, text.indexOf("mdi:")), undefined, text);
  }
});

test("data images only accept SVG path geometry", () => {
  assert.ok(
    iconImage("M1,1L2 2Z", true)?.startsWith("data:image/svg+xml;base64,"),
  );
  for (const path of [
    'M0 0"/><script/>',
    "url(https://example.com)",
    null,
    {},
    "M".repeat(33000),
  ])
    assert.equal(iconImage(path, false), undefined);
});

test("cache paths and missing names for a single connection", async () => {
  const calls: unknown[] = [];
  const load = iconPaths(
    {
      async request<T>(type: string, fields?: Record<string, unknown>) {
        calls.push([type, fields]);
        return { lamp: "M0 0Z" } as T;
      },
    },
    false,
  );
  assert.equal(
    (await load(["mdi:lamp", "hass:lamp", "mdi:missing", "phu:lamp"])).get(
      "hass:lamp",
    ),
    "M0 0Z",
  );
  await load(["mdi:missing", "mdi:lamp"]);
  assert.deepEqual(calls, [
    ["spook/editor/mdi_paths", { names: ["lamp", "missing"] }],
  ]);
});

test("overlapping batches share drawings across aliases and respect the request limit", async () => {
  const calls: string[][] = [];
  const load = iconPaths(
    {
      async request<T>(_type: string, fields?: Record<string, unknown>) {
        const names = fields?.names as string[];
        calls.push(names);
        return Object.fromEntries(names.map((name) => [name, "M0 0Z"])) as T;
      },
    },
    true,
  );
  const names = Array.from({ length: 65 }, (_, i) => `mdi:lamp-${i}`);
  const [first, second] = await Promise.all([
    load(names),
    load(["hass:lamp-0", "mdi:lamp-64", "spook:ghost"]),
  ]);
  assert.deepEqual(calls, [
    names.slice(0, 64),
    names.slice(64),
    ["spook:ghost"],
  ]);
  assert.equal(first.get("mdi:lamp-0"), "M0 0Z");
  assert.deepEqual([...second.values()], ["M0 0Z", "M0 0Z", "M0 0Z"]);
});

test("a failed shared drawing request can be retried", async () => {
  let calls = 0;
  const load = iconPaths(
    {
      async request<T>() {
        if (++calls === 1) throw new Error("offline");
        return { lamp: "M0 0Z" } as T;
      },
    },
    false,
  );
  await Promise.all([
    assert.rejects(load(["mdi:lamp"]), /offline/),
    assert.rejects(load(["hass:lamp"]), /offline/),
  ]);
  assert.equal(calls, 1);
  assert.equal((await load(["mdi:lamp"])).get("mdi:lamp"), "M0 0Z");
  assert.equal(calls, 2);
});

test("icon completion skips long tokens before spaces and closing quotes", () => {
  const token = "a".repeat(50_000);
  for (const text of [`name: ${token} `, `name: "${token}"`])
    assert.equal(iconPosition(text, text.length), undefined);
});

test("icon completion and hover keep surrounding YAML intact", () => {
  for (const raw of [
    "icon: |",
    "icon: mdi:|",
    "icon: 'my:|lamp' # hi",
    "- icon_on: phu:la|mp",
    'card: {icon: "spook:gh|ost", name: test}',
    "state_icon: | # note",
  ]) {
    const text = raw.replace("|", "");
    const position = iconPosition(text, raw.indexOf("|"));
    assert.ok(position, raw);
    assert.equal(text.slice(position.start, position.end), position.value);
    assert.equal(text.slice(position.start, raw.indexOf("|")), position.query);
  }
  for (const raw of [
    "icon: |!secret lamp\nname: test\n",
    "base: &base\n  icon: |\ncopy: *base",
    "icon: |\nicon: mdi:lamp",
    "# icon: mdi:|",
    "name: mdi:|",
    "content: >\n  icon: mdi:|",
    "icon: '{{ mdi:| }}'",
    "icon: mdi:lamp # fake: |",
    "icon: http://example.org/|",
  ]) {
    assert.equal(
      iconPosition(raw.replace("|", ""), raw.indexOf("|")),
      undefined,
      raw,
    );
  }
});

test("search the connected catalog by name or keyword and preserve legacy MDI prefixes", () => {
  const icons = iconCatalog({
    "mdi:lamp-off": [],
    "mdi:lamp": [],
    "spook:ghost": ["haunted"],
    "phu:lamp": [],
    "my:light": ["lamp"],
    "bad:name/": [],
    "broken:icon": 1,
  });
  assert.equal(icons.length, 5);
  assert.deepEqual(
    iconChoices(icons, "hass:lamp").map((item) => item.id),
    ["hass:lamp", "hass:lamp-off"],
  );
  assert.deepEqual(
    iconChoices(icons, "lamp", 2).map((item) => item.id),
    ["mdi:lamp", "phu:lamp"],
  );
  assert.equal(iconChoices(icons, "haunt")[0].id, "spook:ghost");
  assert.equal(iconChoices(icons, "phu:la")[0].id, "phu:lamp");
  assert.deepEqual(iconChoices(icons, "other:"), []);
});

test("request drawings by full name and render only safe geometry", async () => {
  const drawing = {
    path: "M1 1L4 2Z",
    secondaryPath: "M1 0L2 3Z",
    viewBox: "0 0 48 48",
  };
  const load = iconPaths(
    {
      async request<T>(type: string, fields?: Record<string, unknown>) {
        assert.equal(type, "spook/editor/icons");
        assert.deepEqual(fields, { names: ["phu:lamp", "mdi:lamp"] });
        return { "phu:lamp": drawing, "mdi:lamp": { path: "M1 1Z" } } as T;
      },
    },
    true,
  );
  const paths = await load(["phu:lamp", "hass:lamp", "mdi:lamp"]);
  assert.deepEqual(paths.get("hass:lamp"), paths.get("mdi:lamp"));
  const image = iconImage(paths.get("phu:lamp"), false, 36);
  assert.ok(image);
  const svg = atob(image.split(",")[1]);
  assert.match(svg, /viewBox="0 0 48 48"/);
  assert.equal(svg.match(/<path/g)?.length, 2);
  for (const patch of [
    { secondaryPath: 'M1"/><script/>' },
    { viewBox: "0 0 1 -1" },
    { viewBox: '0 0 2 2" onload="bad' },
  ])
    assert.equal(iconImage({ ...drawing, ...patch }, true), undefined);
});

test("do not draw a placeholder even when its key resembles an icon", () => {
  assert.deepEqual(
    iconReferences("icon: !secret mdi:lamp\nicon_on: !input mdi:fan\n"),
    [],
  );
});

test("action and platform icons use separate home catalogs and reject malformed resources", async () => {
  const calls: unknown[] = [];
  const icon = operationIcons({
    async request<T>(type: string, args?: Record<string, unknown>) {
      calls.push([type, args]);
      return {
        resources: {
          light: {
            turn_on: { service: "mdi:lightbulb-on" },
            turned_on: { trigger: "custom:power" },
            is_on: { condition: "https://example.org" },
          },
        },
      } as T;
    },
  });
  assert.equal(await icon("trigger", "state"), undefined);
  assert.equal(await icon("action", "light.turn_on"), "mdi:lightbulb-on");
  assert.equal(await icon("action", "light.unknown"), undefined);
  assert.equal(await icon("trigger", "light.turned_on"), "custom:power");
  assert.equal(await icon("condition", "light.is_on"), undefined);
  assert.deepEqual(
    calls,
    ["services", "triggers", "conditions"].map((category) => [
      "frontend/get_icons",
      { category },
    ]),
  );
});

test("domain icons share one lookup per home and use only the component default", async () => {
  const calls: unknown[] = [];
  const icon = domainIcons({
    async request<T>(type: string, args?: Record<string, unknown>) {
      calls.push([type, args]);
      return {
        resources: {
          light: { _: { default: "mdi:lamp" } },
          sensor: { temperature: { default: "mdi:thermometer" } },
          switch: { _: { default: "https://example.org" } },
        },
      } as T;
    },
  });
  assert.deepEqual(
    await Promise.all(["light", "sensor", "switch", "unknown"].map(icon)),
    ["mdi:lamp", "mdi:eye", undefined, undefined],
  );
  assert.deepEqual(calls, [
    ["frontend/get_icons", { category: "entity_component" }],
  ]);
});

test("domains without entity components use Home Assistant's frontend icons", async () => {
  const icon = domainIcons({
    async request<T>() {
      return { resources: {} } as T;
    },
  });
  for (const [domain, name] of Object.entries({
    battery: "battery",
    counter: "counter",
    door: "door-open",
    garage_door: "garage-open",
    gate: "gate",
    homeassistant: "home-assistant",
    humidity: "water-percent",
    illuminance: "brightness-6",
    moisture: "water",
    motion: "motion-sensor",
    occupancy: "home-account",
    power: "flash",
    schedule: "calendar-clock",
  }))
    assert.equal(await icon(domain), "mdi:" + name);
  assert.equal(await icon("constructor"), undefined);
  assert.equal(await icon("spook"), "spook:ghost");
  assert.equal(await icon("vibration"), "mdi:vibrate");
  assert.equal(await icon("backup"), "mdi:backup-restore");
});
