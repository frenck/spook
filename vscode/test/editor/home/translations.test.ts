import assert from "node:assert/strict";
import test from "node:test";

import { fieldsOf } from "../../../src/editor/completion/action-fields.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";
import { translatedServices } from "../../../src/editor/home/translations.ts";

test("translated action metadata labels grouped fields without adding services or mutating the schema", () => {
  const selector = { number: { min: 0, max: 100 } };
  const services = {
    light: {
      turn_on: {
        name: "Turn on",
        fields: { group: { fields: { brightness_pct: { selector } } } },
      },
    },
  };
  const translated = translatedServices(services, {
    "component.light.services.turn_on.name": "Aan",
    "component.light.services.turn_on.fields.brightness_pct.description":
      "Helderheid",
    "component.light.services.turn_on.fields.secret.name": "Ignore",
    "component.light.services.fake.name": "Ignored",
  });
  assert.equal(services.light.turn_on.name, "Turn on");
  assert.deepEqual(
    [...fieldsOf(translated, "light.turn_on")],
    [["brightness_pct", { selector, description: "Helderheid" }]],
  );
  assert.deepEqual(Object.keys((translated as typeof services).light), [
    "turn_on",
  ]);
});

test("one translation request per catalog and connection, even across service refreshes", async () => {
  const requests: unknown[] = [];
  const home = homeData(
    {
      async request<T>(type: string, args?: Record<string, unknown>) {
        if (type === "get_services") return { light: { turn_on: {} } } as T;
        requests.push([type, args]);
        return {
          resources: {
            "component.light.services.turn_on.name": "Aan",
            "component.light.triggers.turned_on.description": "Lamp aan",
            "component.light.conditions.is_off.name": "Uit",
          },
        } as T;
      },
      async subscribe(type, _, event) {
        event(
          type.startsWith("trigger")
            ? { "light.turned_on": {} }
            : { "light.is_off": {} },
        );
        return () => {};
      },
    },
    [],
    "zh-cn",
  );
  assert.equal((await home.actions()).actions[0].name, "Aan");
  home.invalidateActions();
  assert.equal((await home.actions()).actions[0].name, "Aan");
  assert.equal(
    (await home.platforms.catalog("trigger")).get("light.turned_on")
      ?.description,
    "Lamp aan",
  );
  assert.equal(
    (await home.platforms.catalog("condition")).get("light.is_off")?.name,
    "Uit",
  );
  assert.deepEqual(
    requests,
    ["services", "triggers", "conditions"].map((category) => [
      "frontend/get_translations",
      { language: "zh-Hans", category },
    ]),
  );
  home.platforms.dispose();
});

test("missing frontend leaves native metadata intact", async () => {
  const home = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_services")
          return { demo: { run: { name: "Demo" } } } as T;
        throw new Error("unknown_command");
      },
    },
    [],
    "en",
  );
  assert.equal((await home.actions()).actions[0].name, "Demo");
  assert.equal(await home.actionDocs("demo.run"), undefined);
});

test("state labels prefer device class and share only language resources within one home", async () => {
  const requests: unknown[] = [];
  function home(language: string, label: string) {
    return homeData(
      {
        async request<T>(command: string, args?: Record<string, unknown>) {
          requests.push([command, args]);
          return {
            resources: {
              "component.binary_sensor.entity_component.door.state.on": label,
              "component.binary_sensor.entity_component._.state.on": "Aan",
              "component.binary_sensor.entity_component._.state.off": "Uit",
              "component.binary_sensor.entity_component._.state.unavailable":
                "Ignore",
            },
          } as T;
        },
      },
      [],
      language,
    );
  }
  const door = { id: "binary_sensor.hall", deviceClass: "door", state: "off" };
  const first = home("nl", " Open ");
  assert.deepEqual(requests, []);
  const [lookup, again] = await Promise.all([
    first.stateLabels(),
    first.stateLabels(),
  ]);
  assert.equal(lookup(door, "on"), "Open");
  assert.equal(again(door, "off"), "Uit");
  assert.equal(lookup({ ...door, deviceClass: "motion" }, "on"), "Aan");
  assert.equal(lookup({ ...door, id: "light.hall" }, "on"), undefined);
  assert.equal(lookup(door, "unavailable"), undefined);
  assert.equal(lookup(door, "missing"), undefined);
  assert.equal(
    (await home("nl", "Geopend").stateLabels())(door, "on"),
    "Geopend",
  );
  assert.equal((await home("de", "Offen").stateLabels())(door, "on"), "Offen");
  assert.equal((await first.stateLabels())(door, "on"), "Open");
  assert.deepEqual(
    requests,
    ["nl", "nl", "de"].map((language) => [
      "frontend/get_translations",
      { language, category: "entity_component" },
    ]),
  );
});

test("unsafe labels fall back to plain state names or no translation", async () => {
  const resources: Record<string, unknown> = {};
  const invalid = [
    " ",
    1,
    null,
    {},
    "line\nbreak",
    "a\u202Eb",
    "$(trash)",
    "<script>",
    "[click](command:test)",
    "{name}",
    "x".repeat(161),
  ];
  for (const [index, value] of invalid.entries())
    resources[`component.sensor.entity_component._.state.s${index}`] = value;
  resources["component.sensor.entity_component.power.state.ok"] = "$(x)";
  resources["component.sensor.entity_component._.state.ok"] = "Éteint";
  const lookup = await homeData(
    {
      async request<T>() {
        return { resources } as T;
      },
    },
    [],
    "fr",
  ).stateLabels();
  const entity = { id: "sensor.main", state: "ok", deviceClass: "power" };
  assert.equal(lookup(entity, "ok"), "Éteint");
  for (const index of invalid.keys())
    assert.equal(lookup(entity, "s" + index), undefined);
  const missing = await homeData(
    {
      async request() {
        throw new Error("unknown_command");
      },
    },
    [],
    "fr",
  ).stateLabels();
  assert.equal(missing(entity, "ok"), undefined);
});
