import assert from "node:assert/strict";
import test from "node:test";
import { homeData } from "../../../src/editor/home/home-data.ts";
import { fieldsOf } from "../../../src/editor/completion/action-fields.ts";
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
    "nl",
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
      { language: "nl", category },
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
