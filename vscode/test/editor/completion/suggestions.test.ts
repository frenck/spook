import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { completionPosition } from "../../../src/editor/completion/action-position.ts";
import {
  describe,
  suggestions,
} from "../../../src/editor/completion/suggestions.ts";
import { homeData, watchHome } from "../../../src/editor/home/home-data.ts";
import { numberRange } from "../../../src/editor/hover/number-range.ts";

const services = {
  custom: {
    set_mode: {
      target: { entity: [{ domain: ["sensor"] }] },
      fields: {
        mode: {
          required: true,
          selector: {
            select: { options: ["off", "true", "1", "night's mode"] },
          },
        },
        notify: { selector: { boolean: {} } },
      },
    },
  },
};
const states = [
  {
    entity_id: "sensor.room",
    state: "12",
    attributes: { friendly_name: "Hallway", unit_of_measurement: "lx" },
  },
  { entity_id: "switch.room", state: "off" },
];
const step = "actions:\n  - action: custom.set_mode\n    ";
function context(line: string) {
  const draft = step + line;
  const result = completionPosition(draft.replace("|", ""), draft.indexOf("|"));
  assert.ok(result);
  return result;
}

test("target, state hover and required fields share only the current connection's requests", async () => {
  const requests: string[] = [];
  const data = homeData({
    async request<T>(type: string) {
      requests.push(type);
      return (type === "get_services" ? services : states) as T;
    },
  });
  const entity = context("target:\n      entity_id: |");
  const [targets, fields, hover] = await Promise.all([
    suggestions(data, entity, ""),
    suggestions(data, context("data:\n      |"), ""),
    describe(data, entity, "sensor.room"),
  ]);
  assert.deepEqual(
    targets.map((item) => item.label),
    ["sensor.room"],
  );
  assert.equal(hover?.detail, "Hallway · 12 lx");
  assert.equal(fields[0].insertText, "mode: ");
  assert.equal(fields[0].required, true);
  assert.deepEqual(requests, ["get_services", "get_states"]);
  const other = homeData({
    async request<T>() {
      return [] as T;
    },
  });
  assert.deepEqual(await suggestions(other, entity, ""), []);
});

test("inserting an option preserves strings and booleans in YAML", async () => {
  const data = homeData({
    async request<T>() {
      return services as T;
    },
  });
  for (const quote of ["", "'", '"']) {
    const span = context(`data:\n      mode: ${quote}|${quote}`);
    const choices = await suggestions(data, span, quote);
    assert.deepEqual(
      choices.map((choice) => parse(quote + choice.insertText + quote)),
      ["off", "true", "1", "night's mode"],
    );
  }
  const choices = await suggestions(
    data,
    context("data:\n      notify: |"),
    "",
  );
  assert.deepEqual(
    choices.map((choice) => parse(choice.insertText!)),
    [true, false],
  );
});

test("a failed request can be retried immediately", async () => {
  let failed = false;
  const data = homeData({
    async request<T>() {
      if (!failed) {
        failed = true;
        throw new Error("offline");
      }
      return services as T;
    },
  });
  await assert.rejects(data.actions(), /offline/);
  assert.equal((await data.actions()).actions[0].id, "custom.set_mode");
});

test("offer a follow-up only for supported selectors and keep typed values unquoted", async () => {
  const data = homeData({
    async request<T>() {
      return services as T;
    },
  });
  const fields = await suggestions(data, context("data:\n      |"), "");
  assert.ok(fields.find((field) => field.label === "notify")?.suggestValues);
  const choices = await suggestions(
    data,
    context('data:\n      notify: "|"'),
    '"',
  );
  assert.ok(choices.every((choice) => choice.replaceQuotes));
});

test("action schemas supplement selectors and preserve YAML types", async () => {
  const requests: string[] = [];
  const data = homeData(
    {
      async request<T>(type: string, args?: Record<string, unknown>) {
        requests.push(type);
        if (type === "get_services") return services as T;
        assert.deepEqual(args, { action: "custom.set_mode" });
        return {
          schema: {
            required: ["level"],
            properties: {
              level: { type: "number", minimum: 0, maximum: 100 },
              mode: { enum: ["raw"] },
              area_id: { type: "string" },
              metadata: { type: "object" },
              exclude: { type: "object" },
              preset: { enum: ["off", 2, true] },
            },
          },
        } as T;
      },
    },
    ["action.schema"],
  );
  const field = context("data:\n      |");
  const [fields, hover, action] = await Promise.all([
    suggestions(data, field, ""),
    describe(data, field, "level"),
    describe(data, { kind: "action" }, "custom.set_mode"),
  ]);
  assert.equal(hover?.detail, "Required · number 0–100");
  assert.match(action?.description ?? "", /Required fields — mode, level/);
  assert.deepEqual(
    fields.map((item) => item.label),
    ["mode", "level", "notify", "preset"],
  );
  assert.ok(fields.find((item) => item.label === "preset")?.suggestValues);
  const preset = await suggestions(data, context("data:\n      preset: |"), "");
  assert.deepEqual(
    preset.map((item) => parse(item.insertText!)),
    ["off", 2, true],
  );
  const modes = await suggestions(data, context("data:\n      mode: |"), "");
  assert.equal(modes[0].label, "off");
  assert.deepEqual(requests, ["get_services", "spook/editor/action_schema"]);
  data.invalidateActions();
  await suggestions(data, field, "");
  assert.equal(requests.length, 4);
});

test("schema failures leave selector completion available and retryable", async () => {
  let calls = 0;
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_services") return services as T;
        if (!calls++) throw new Error("unavailable");
        return { schema: { properties: { extra: { type: "boolean" } } } } as T;
      },
    },
    ["action.schema"],
  );
  const field = context("data:\n      |");
  const labels = async () =>
    (await suggestions(data, field, "")).map((item) => item.label);
  assert.deepEqual(await labels(), ["mode", "notify"]);
  assert.deepEqual(await labels(), ["mode", "notify", "extra"]);
});

test("registration events invalidate cached schemas and release both subscriptions", async () => {
  const listeners = new Map<unknown, (event: unknown) => void>();
  let requests = 0;
  const data = homeData(
    {
      async request<T>() {
        requests++;
        return { schema: null } as T;
      },
    },
    ["action.schema"],
  );
  const stop = watchHome(
    {
      async subscribe(type, fields, listener) {
        assert.equal(type, "subscribe_events");
        listeners.set(fields.event_type, listener);
        return () => {
          listeners.delete(fields.event_type);
        };
      },
    },
    data,
  );
  await data.schema("light.turn_on");
  for (const event of ["service_registered", "service_removed"]) {
    listeners.get(event)!({});
    await data.schema("light.turn_on");
  }
  assert.equal(requests, 3);
  stop();
  await Promise.resolve();
  assert.equal(listeners.size, 0);
});

test("action hovers keep descriptions separate from required inputs and target domains", async () => {
  const data = homeData({
    async request<T>() {
      return {
        custom: {
          set_mode: {
            ...services.custom.set_mode,
            name: "Choose mode",
            description: "Change how the sensor reports.",
          },
        },
      } as T;
    },
  });
  const result = await describe(data, { kind: "action" }, "custom.set_mode");
  assert.deepEqual(result?.card, {
    kind: "action",
    title: "Choose mode",
    id: "custom.set_mode",
    description: "Change how the sensor reports.",
    facts: [
      { label: "Target domains", value: "sensor" },
      { label: "Required", value: "mode" },
      { label: "Other fields", value: "notify" },
    ],
    docs: "/docs/automation/action/",
  });
  assert.equal(
    await describe(data, { kind: "action" }, "unknown.action"),
    undefined,
  );
});

test("data keys and options use the live selector labels, units and choices", async () => {
  const data = homeData({
    async request<T>() {
      return {
        custom: {
          set_mode: {
            fields: {
              mode: {
                name: "Preset",
                required: true,
                description: "Select an operating mode.",
                selector: {
                  select: {
                    options: [
                      { label: "Full speed", value: "fast" },
                      "slow",
                      "quiet",
                      "auto",
                      "off",
                    ],
                  },
                },
              },
              level: {
                name: "Volume",
                selector: {
                  number: { min: 0, max: 100, unit_of_measurement: "%" },
                },
              },
            },
          },
        },
      } as T;
    },
  });
  const key = await describe(data, context("data:\n      mo|de: fast"), "mode");
  assert.equal(key?.card?.title, "Preset");
  assert.equal(key?.card?.value, "Required");
  assert.equal(key?.card?.description, "Select an operating mode.");
  assert.deepEqual(key?.card?.facts?.at(-1), {
    kind: "choices",
    label: "Choices",
    value: "fast, slow, quiet, auto +1",
  });
  const value = context("data:\n      mode: fa|st");
  assert.equal(
    (await describe(data, value, "fast"))?.card?.value,
    "Full speed",
  );
  assert.equal(await describe(data, value, "bogus"), undefined);
  const number = await describe(
    data,
    context("data:\n      leve|l: 80"),
    "level",
  );
  assert.deepEqual(number?.card?.facts, [
    { label: "Input", value: "number 0–100 %" },
  ]);
  const literal = await describe(
    data,
    context("data:\n      level: 8|0"),
    "80",
  );
  assert.equal(literal?.card?.value, "80");
  assert.deepEqual(literal?.card?.facts, number?.card?.facts);
});

test("action hover adds one live target reading and survives a state lookup failure", async () => {
  for (const offline of [false, true]) {
    const requests: string[] = [];
    const data = homeData({
      async request<T>(type: string) {
        requests.push(type);
        if (type === "get_services") return services as T;
        if (offline) throw new Error("Offline");
        return states as T;
      },
    });
    const text = step + "target: {entity_id: sensor.room}";
    const offset = text.indexOf("custom.set_mode");
    const lookup = (text: string) =>
      describe(data, { kind: "action" }, "custom.set_mode", { text, offset });
    await lookup(text.replace("sensor.room", "[sensor.room,sensor.other]"));
    assert.deepEqual(requests, ["get_services"]);
    const card = (await lookup(text))?.card;
    assert.ok(card);
    assert.deepEqual(
      card.facts?.find((f) => f.label === "Target now"),
      offline ? undefined : { label: "Target now", value: "Hallway · 12 lx" },
    );
    assert.deepEqual(requests, ["get_services", "get_states"]);
  }
});

test("action examples stay typed, optional and labeled in completion and hover", async () => {
  const catalog = {
    custom: {
      set_mode: {
        fields: {
          amount: { example: 0, selector: { number: { min: 0, max: 20 } } },
          enabled: { example: false, selector: { boolean: {} } },
          name: { example: "off", selector: { text: {} } },
          password: { example: "private", selector: { text: {} } },
        },
      },
    },
  };
  const data = homeData({
    async request<T>(type: string) {
      return (type === "get_services" ? catalog : {}) as T;
    },
  });
  const field = context("data:\n      |");
  const items = await suggestions(data, field, "");
  const amount = items.find((item) => item.label === "amount");
  assert.equal(amount?.insertText, "amount: ");
  assert.equal(amount?.suggestValues, true);
  assert.match(amount.description!, /Example: 0/);
  const enabled = await describe(data, field, "enabled");
  assert.ok(
    enabled?.card?.facts?.some(
      (f) => f.label === "Example" && f.value === "false",
    ),
  );
  const values = (key: string) =>
    suggestions(data, context("data:\n      " + key + ": |"), "");
  assert.deepEqual(
    (await values("enabled")).map((i) => [i.insertText, i.detail]),
    [
      ["true", undefined],
      ["false", "Example"],
    ],
  );
  assert.equal((await values("amount"))[0].insertText, "0");
  assert.equal((await values("name"))[0].insertText, '"off"');
  assert.deepEqual(await values("password"), []);
  assert.doesNotMatch(JSON.stringify(items), /private/);
});

test("signed decimal hovers preserve the literal and the numeric action field", async () => {
  const data = homeData({
    async request<T>(type: string) {
      assert.equal(type, "get_services");
      return {
        custom: {
          set_mode: {
            fields: {
              offset: {
                name: "Temperature offset",
                selector: { number: { min: -10, max: 10, step: 0.25 } },
              },
            },
          },
        },
      } as T;
    },
  });
  for (const literal of ["-2.50", "+1.25"]) {
    const prefix = step + "data:\n      offset: ";
    const text = prefix + literal + " # adjustment";
    for (const cursor of [
      prefix.length,
      prefix.length + literal.indexOf("."),
    ]) {
      const field = completionPosition(text, cursor);
      assert.equal(field?.kind, "option");
      const range = numberRange(text, cursor);
      assert.ok(range);
      const entry = await describe(
        data,
        field,
        text.slice(range.start, range.end),
      );
      assert.equal(entry?.card?.kind, "option");
      assert.equal(entry.card.title, "Temperature offset");
      assert.equal(entry.card.value, literal);
    }
  }
});

test("unsaved direct scripts say which fields Home Assistant uses, and nothing else changes", async () => {
  const scriptServices = {
    ...services,
    script: {
      morning: {
        name: "Morning",
        fields: {
          level: { required: true, selector: { number: { min: 0, max: 5 } } },
          notify: { selector: { boolean: {} } },
        },
      },
      turn_on: { description: "Start a script in the background." },
    },
  };
  const saved = homeData({
    async request<T>() {
      return scriptServices as T;
    },
  });
  const unsaved = {
    ...saved,
    async actions() {
      return {
        ...(await saved.actions()),
        draftScripts: new Set(["script.morning", "script.turn_on"]),
      };
    },
  };
  const call = (line: string) => {
    const draft = "actions:\n  - action: script.morning\n    " + line;
    const result = completionPosition(
      draft.replace("|", ""),
      draft.indexOf("|"),
    );
    assert.ok(result);
    return result;
  };
  const note =
    "Home Assistant uses the saved fields until the script is saved.";
  const action = { kind: "action" } as const;

  const actionHover = await describe(unsaved, action, "script.morning");
  const savedActionHover = await describe(saved, action, "script.morning");
  assert.deepEqual(actionHover?.card?.facts?.[0], {
    label: "Unsaved script",
    value: note,
  });
  assert.deepEqual(
    actionHover?.card?.facts?.slice(1),
    savedActionHover?.card?.facts,
  );
  assert.equal(actionHover?.description, savedActionHover?.description);

  const fieldHover = await describe(unsaved, call("data:\n      |"), "level");
  const savedFieldHover = await describe(
    saved,
    call("data:\n      |"),
    "level",
  );
  assert.equal(fieldHover?.card?.facts?.[0].label, "Unsaved script");
  assert.deepEqual(
    fieldHover?.card?.facts?.slice(1),
    savedFieldHover?.card?.facts,
  );
  assert.equal(
    fieldHover?.card?.description,
    savedFieldHover?.card?.description,
  );

  const [fields, savedFields] = await Promise.all([
    suggestions(unsaved, call("data:\n      |"), ""),
    suggestions(saved, call("data:\n      |"), ""),
  ]);
  const level = fields.find((item) => item.label === "level");
  const savedLevel = savedFields.find((item) => item.label === "level");
  assert.equal(savedLevel?.detail, "Required · number 0–5");
  assert.equal(level?.detail, "Unsaved script · " + savedLevel?.detail);
  assert.equal(level?.description, note);
  assert.equal(savedLevel?.description, undefined);
  assert.deepEqual(
    fields.map((item) => item.insertText),
    savedFields.map((item) => item.insertText),
  );

  // Other scripts and the script.turn_on control keep their normal responses.
  assert.deepEqual(
    await describe(unsaved, action, "script.turn_on"),
    await describe(saved, action, "script.turn_on"),
  );
  assert.deepEqual(
    await describe(unsaved, action, "custom.set_mode"),
    await describe(saved, action, "custom.set_mode"),
  );
});

test("number field completion and both hovers use the selected entity's limits", async () => {
  for (const domain of ["input_number", "number"]) {
    const action = domain + ".set_value";
    const entity = domain + ".office";
    const data = homeData({
      async request<T>(type: string) {
        if (type === "get_services")
          return {
            [domain]: {
              set_value: {
                fields: {
                  value: {
                    name: "Reading",
                    required: true,
                    selector:
                      domain === "number"
                        ? { text: {} }
                        : { number: { min: 0, step: 0.001 } },
                    example: 42,
                  },
                },
              },
            },
          } as T;
        return [
          {
            entity_id: entity,
            state: "2",
            attributes: {
              min: -10,
              max: 10,
              unit_of_measurement: "°C",
              step: 0.5,
            },
          },
        ] as T;
      },
    });
    const base = `actions:\n  - action: ${action}\n    target: {entity_id: ${entity}}\n    data:\n      `;
    const text = base + "value: -3.25";
    const field = completionPosition(base, base.length)!;
    const [item] = await suggestions(data, field, "", {
      text: base,
      offset: base.length,
    });
    assert.match(item.detail!, /Reading · number -10–10 °C · step 0.5/);
    assert.doesNotMatch(item.description ?? "", /42/);
    for (const id of ["value", "-3.25"]) {
      const offset = text.lastIndexOf(id);
      const context = completionPosition(text, offset + 1)!;
      const hit = await describe(data, context, id, { text, offset });
      assert.equal(hit?.card?.facts?.[0].value, "number -10–10 °C · step 0.5");
    }
    const unknown = base.replace(entity, "{{ target }}");
    const [generic] = await suggestions(data, field, "", {
      text: unknown,
      offset: unknown.length,
    });
    assert.equal(generic.detail, "Required · Reading · number");
  }
});

test("an integration action is completed by its full ID from the Home Assistant catalog", async () => {
  const data = homeData({
    async request<T>(type: string) {
      assert.equal(type, "get_services");
      return {
        notify: {
          mobile_app_pixel: {
            name: "Send to Pixel",
            description: "Send a notification to the Pixel phone.",
            fields: { message: { required: true, selector: { text: {} } } },
          },
        },
      } as T;
    },
  });
  const draft = "actions:\n  - action: notify.mobile_app_p|";
  const position = completionPosition(
    draft.replace("|", ""),
    draft.indexOf("|"),
  );
  assert.ok(position);
  const items = await suggestions(data, position, "");
  const pixel = items.find((item) => item.label === "notify.mobile_app_pixel");
  assert.equal(pixel?.detail, "Send to Pixel");
  assert.equal(pixel?.description, "Send a notification to the Pixel phone.");
  const hover = await describe(
    data,
    { kind: "action" },
    "notify.mobile_app_pixel",
  );
  assert.equal(hover?.card?.title, "Send to Pixel");
});

test("action hovers prioritize a safe required example and verified target options", async () => {
  const catalog = {
    custom: {
      set_mode: {
        ...services.custom.set_mode,
        fields: {
          notify: { example: false },
          mode: { ...services.custom.set_mode.fields.mode, example: "off" },
          speed: { filter: { supported_features: [1] }, example: 30 },
          volume: { filter: { supported_features: [2] }, example: 10 },
        },
      },
    },
  };
  const data = homeData({
    async request<T>(type: string) {
      return (
        type === "get_services"
          ? catalog
          : [
              {
                ...states[0],
                attributes: { ...states[0].attributes, supported_features: 1 },
              },
            ]
      ) as T;
    },
  });
  const text = step + "target: {entity_id: sensor.room}";
  const result = await describe(data, { kind: "action" }, "custom.set_mode", {
    text,
    offset: text.indexOf("custom.set_mode"),
  });
  const facts = result?.card?.facts;
  assert.deepEqual(facts?.slice(0, 3), [
    { label: "Target now", value: "Hallway · 12 lx" },
    { label: "Required", value: "mode" },
    { label: "Example", value: 'mode: "off"' },
  ]);
  assert.deepEqual(parse(facts[2].value), { mode: "off" });
  assert.deepEqual(facts?.[3], {
    label: "Supported by target",
    value: "speed",
  });
  assert.doesNotMatch(JSON.stringify(facts), /volume/);
});

test("action hovers omit unsafe, truncated and unverified device examples", async () => {
  const data = homeData({
    async request<T>(type: string) {
      assert.equal(type, "get_services");
      return {
        custom: {
          set_mode: {
            fields: {
              password: { example: "private" },
              caption: { example: "a".repeat(90) },
              speed: { filter: { supported_features: [1] }, example: 30 },
              on: { example: false },
            },
          },
        },
      } as T;
    },
  });
  const text = step + 'target: {entity_id: "{{ target }}"}';
  const result = await describe(data, { kind: "action" }, "custom.set_mode", {
    text,
    offset: text.indexOf("custom.set_mode"),
  });
  assert.deepEqual(result?.card?.facts?.[0], {
    label: "Example",
    value: '"on": false',
  });
  assert.doesNotMatch(
    JSON.stringify(result),
    /private|Target now|Supported by target/,
  );
});

test("action hover derives percentage examples only for verified target sliders", async () => {
  for (const mode of ["brightness", "onoff", "unknown"]) {
    const data = homeData({
      async request<T>(type: string) {
        const filter = {
          attribute: { supported_color_modes: ["brightness", "rgb"] },
        };
        const selector = {
          number: { min: 0, max: 100, unit_of_measurement: "%" },
        };
        if (type === "get_services")
          return {
            light: {
              turn_on: {
                fields: {
                  brightness_pct: { filter, selector },
                },
              },
            },
          } as T;
        return [
          {
            entity_id: "light.hall",
            state: "off",
            attributes: {
              friendly_name: "Hallway",
              supported_color_modes: [mode],
            },
          },
        ] as T;
      },
    });
    const text =
      "sequence:\n  - action: light.turn_on\n    target: {entity_id: light.hall}";
    const result = await describe(data, { kind: "action" }, "light.turn_on", {
      text,
      offset: text.indexOf("light.turn_on"),
    });
    const facts = result?.card?.facts;
    if (mode === "brightness")
      assert.deepEqual(facts, [
        { label: "Target now", value: "Hallway · off" },
        { label: "Example", value: "brightness_pct: 75" },
        { label: "Supported by target", value: "brightness_pct" },
      ]);
    else
      assert.ok(
        !facts?.some(
          (fact) =>
            fact.label === "Example" || fact.label === "Supported by target",
        ),
      );
  }
});
