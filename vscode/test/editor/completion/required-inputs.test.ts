import assert from "node:assert/strict";
import test from "node:test";

import { inputsAfterChoice } from "../../../src/editor/completion/required-inputs.ts";
import type { CompletionSource } from "../../../src/editor/completion/source.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

const services = {
  light: { turn_on: { target: { entity: [{}] }, fields: { transition: {} } } },
  notify: {
    send: {
      target: { entity: [{}] },
      fields: { message: { required: true }, title: {} },
    },
  },
  weather: {
    forecast: {
      fields: {
        type: {
          required: true,
          selector: { select: { options: ["daily", "hourly"] } },
        },
      },
      response: { optional: false },
    },
  },
  homeassistant: { restart: { fields: {} } },
};
const data = {
  async actions() {
    const actions = Object.entries(services).flatMap(([domain, group]) =>
      Object.keys(group).map((name) => ({ id: domain + "." + name })),
    );
    return { services, actions };
  },
  async schema() {
    return new Map();
  },
  platforms: homeData(
    {
      async subscribe(_, __, listener) {
        listener({
          "light.turned_on": {
            target: { entity: [{}] },
            fields: { behavior: { required: true } },
          },
        });
        return () => {};
      },
      async request<T>(_: string, args?: Record<string, unknown>) {
        if (!args?.platform) return { platforms: ["state"] } as T;
        if (args.platform !== "state") return { schema: {} } as T;
        return {
          schema: {
            properties: { trigger: {}, entity_id: {} },
            required: ["trigger", "entity_id"],
          },
        } as T;
      },
    },
    ["platform.schema"],
  ).platforms,
} as unknown as CompletionSource["data"];

const offline = { data: undefined };

// The document after the skeleton lands, with the cursor marked by ¦.
async function fill(
  kind: CompletionSource["kind"],
  marked: string,
  { data: home }: Pick<CompletionSource, "data"> = { data },
) {
  const offset = marked.indexOf("¦");
  const text = marked.replaceAll("¦", "");
  const plan = await inputsAfterChoice({ text, kind, data: home }, offset);
  return (
    plan && text.slice(0, plan.start) + plan.snippet + text.slice(plan.start)
  );
}

test("an action gets its target, then its required data", async () => {
  assert.equal(
    await fill(
      "automation",
      "actions:\n  - alias: Tell me\n    action: notify.send¦ # soon\n  - delay: 5\n",
    ),
    `actions:
  - alias: Tell me
    action: notify.send # soon
    target:
      entity_id: $1
    data:
      message: $2
  - delay: 5
`,
  );
  assert.equal(
    await fill("script", "sequence:\n  - action: weather.forecast¦"),
    `sequence:
  - action: weather.forecast
    data:
      type: $1
    response_variable: $2`,
  );
  assert.equal(
    await fill("script", "sequence:\n  - action: homeassistant.restart¦"),
    undefined,
  );
});

test("a row that was filled in before stays as it is", async () => {
  for (const text of [
    "sequence:\n  - action: notify.send¦\n    data:\n      message: Hi",
    "sequence:\n  - action: notify.send¦\n    target:\n      area_id: hall",
    "sequence:\n  - action: light.turn_on¦\n    entity_id: light.hall",
    "sequence:\n  - {action: notify.send¦}",
    "sequence:\n  - action: notify.unknown¦",
    "sequence:\n  - action: notify.send\n    alias: Hi¦",
  ])
    assert.equal(await fill("script", text), undefined, text);
  assert.equal(
    await fill("script", "sequence:\n  - action: notify.send¦", offline),
    undefined,
  );
});

test("triggers fill in what they need in their own layout", async () => {
  assert.equal(
    await fill("automation", "triggers:\n  - trigger: state¦\nactions: []"),
    "triggers:\n  - trigger: state\n    entity_id: $1\nactions: []",
  );
  assert.equal(
    await fill("automation", "triggers:\n  - trigger: light.turned_on¦"),
    `triggers:
  - trigger: light.turned_on
    target:
      entity_id: $1
    options:
      behavior: $2`,
  );
  assert.equal(
    await fill(
      "automation",
      "triggers:\n  - trigger: state¦\n    entity_id: light.hall",
    ),
    undefined,
  );
});

test("a tap action follows the same rules, without a response", async () => {
  const card =
    "views:\n  - cards:\n      - type: tile\n        entity: light.hall\n        tap_action:\n          action: perform-action\n          perform_action: ";
  assert.equal(
    await fill("dashboard", card + "notify.send¦"),
    card +
      `notify.send
          target:
            entity_id: $1
          data:
            message: $2`,
  );
  assert.equal(
    await fill("dashboard", card + "weather.forecast¦"),
    card + "weather.forecast\n          data:\n            type: $1",
  );
});

test("cards and rows lay out their required settings without a home", async () => {
  const cards = "views:\n  - cards:\n      - type: ";
  const row = cards + "entities\n        entities:\n          - type: ";
  for (const [text, added] of [
    [cards + "tile¦", "\n        entity: $1"],
    [cards + "glance¦", "\n        entities:\n          - $1"],
    [
      cards + "conditional¦",
      "\n        conditions:\n          - $1\n        card:\n          type: $2",
    ],
    [cards + "logbook¦", "\n        target:\n          entity_id: $1"],
    [row + "attribute¦", "\n            entity: $1\n            attribute: $2"],
    [row + "weblink¦", "\n            url: $1"],
  ])
    assert.equal(
      await fill("dashboard", text, offline),
      text.replaceAll("¦", "") + added,
      text,
    );

  for (const text of [
    cards + "tile¦\n        entity: light.hall",
    cards + "heading¦",
    cards + "map¦",
    cards + "custom:thing¦",
    row + "divider¦",
    cards + "entity-filter\n        card:\n          type: glance¦",
  ])
    assert.equal(await fill("dashboard", text, offline), undefined, text);
});

test("a blueprint gets its required inputs", async () => {
  const blueprints = async () => [
    {
      path: "frenck/motion.yaml",
      name: "Motion",
      inputs: [
        { id: "sensor", name: "Sensor", selector: { entity: {} } },
        { id: "wait", name: "Wait", default: 5 },
        { id: "on", name: "On" },
        { id: "extra", name: "Extra", visible: false },
      ],
    },
    { path: "frenck/none.yaml", name: "None", inputs: [] },
  ];
  const home = { data: { blueprints } as unknown as typeof data };
  const using = (path: string) => "use_blueprint:\n  path: " + path;
  const inputs = '\n  input:\n    sensor: $1\n    "on": $2';

  assert.equal(
    await fill("automation", using("frenck/motion.yaml¦\n"), home),
    using("frenck/motion.yaml") + inputs + "\n",
  );
  assert.equal(
    await fill("automation", using('"frenck/motion.yaml"¦ # mine'), home),
    using('"frenck/motion.yaml" # mine') + inputs,
  );
  for (const text of [
    using("frenck/none.yaml¦"),
    using("frenck/unknown.yaml¦"),
    using("frenck/motion.yaml¦\n  input: {}"),
    using("frenck/motion.yaml\nalias: Hall¦"),
  ])
    assert.equal(await fill("automation", text, home), undefined);
  assert.equal(
    await fill("automation", using("frenck/motion.yaml¦"), offline),
    undefined,
  );
});
