import assert from "node:assert/strict";
import test from "node:test";
import type { CompletionSource } from "../../../../src/editor/completion/source.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import { spokenRows } from "../../../../src/editor/target-insertion/entity-first/rows.ts";
import { spokenStep } from "../../../../src/editor/target-insertion/entity-first/steps.ts";

const states = [
  { id: "binary_sensor.hall", state: "off", name: "Hall motion" },
  { id: "sensor.attic", state: "21.5", name: "Attic temperature", unit: "°C" },
  { id: "person.sam", state: "home", name: "Sam" },
  { id: "select.mode", state: "a$b", name: "Odd mode", options: ["a$b"] },
];
const data = {
  entities: async () => states,
  targets: async () => undefined,
  stateLabels: async () => (_: unknown, state: string) =>
    ({ on: "Detected", off: "Clear", not_home: "Away" })[state],
} as unknown as HomeData;

async function rows(list: string, query: string) {
  const text = list + ":\n  - " + query + "\n";
  const source = { text, start: 0, kind: "automation" } as CompletionSource;
  const spoken = spokenStep(source, text.length - 1);
  assert.ok(spoken, query);
  return spokenRows(data, spoken);
}

const first = async (list: string, query: string) =>
  (await rows(list, query))[0]?.snippet;

const label = async (list: string) =>
  (await rows(list, "attic above 25 for 5m"))[0].state;

test("suggestions stay while someone types how long", async () => {
  for (const tail of [" f", " for", " for ", " for 5", " 5"])
    assert.match((await first("triggers", "hall motion off" + tail))!, /off/);
  for (const tail of [" between", " between 18", " between 18 and "])
    assert.ok(await first("triggers", "attic" + tail), tail);
  assert.equal(await first("triggers", "hall motion off xyz"), undefined);
});

test("a trigger from a name, a state and how long", async () => {
  assert.equal(
    await first("triggers", "hall motion off for 5m"),
    `- trigger: state
    entity_id: binary_sensor.hall
    to: "off"
    for: "00:05:00"`,
  );
});

test("the word on is a state, also when it is part of the name", async () => {
  const found = await rows("triggers", "hall motion on");
  assert.match(found[0].snippet, /to: "on"/);
  assert.equal(found[0].state, "Detected");
});

test("a state can be said in the words of the home", async () => {
  assert.match((await first("conditions", "sam away"))!, /state: not_home/);
  assert.match((await first("triggers", "hall detected"))!, /to: "on"/);
});

for (const [query, limits] of [
  ["attic above 25", "above: 25"],
  ["attic temperature < 18.5", "below: 18.5"],
  ["attic below 20,5", "below: 20.5"],
  ["attic below 20,5 °C", "below: 20.5"],
  ["attic between 18 and 21", "above: 18\n    below: 21"],
  ["attic between 18,5 and 21,25", "above: 18.5\n    below: 21.25"],
  ["attic", "${1|above,below|}: $2"],
])
  test("a number gives a range: " + query, async () => {
    assert.equal(
      await first("conditions", query),
      `- condition: numeric_state
    entity_id: sensor.attic
    ${limits}`,
    );
  });

// Half a number, or thousands: 1,000 is one or a thousand.
for (const limit of ["20,", "20.", "1,000", "1.000,5", "20,5,1"])
  test("an unclear number gives no range: " + limit, async () => {
    assert.equal(await first("conditions", "attic below " + limit), undefined);
  });

test("a condition on a number has no duration", async () => {
  assert.doesNotMatch(
    (await first("conditions", "attic above 25 for 5m"))!,
    /for:/,
  );
  assert.match(
    (await first("triggers", "attic above 25 for 5m"))!,
    /for: "00:05:00"/,
  );
  // The label must not promise what the YAML leaves out.
  assert.doesNotMatch(await label("conditions"), /00:05:00/);
  assert.match(await label("triggers"), /00:05:00/);
});

test("steps can wait for a state, or check it", async () => {
  assert.equal(
    await first("actions", "wait for hall off"),
    `- wait_for_trigger:
      - trigger: state
        entity_id: binary_sensor.hall
        to: "off"`,
  );
  assert.equal(
    await first("actions", "if hall on"),
    `- if:
      - condition: state
        entity_id: binary_sensor.hall
        state: "on"
    then:
      - $0`,
  );
  assert.deepEqual(await rows("actions", "hall on"), []);
});

test("a state cannot start a placeholder of the snippet", async () => {
  assert.match((await first("triggers", "odd mode"))!, /to: "a\\\$b"/);
});

test("a key someone is typing gets no entities", async () => {
  for (const query of ["trig", "entity", "id"])
    assert.deepEqual(await rows("triggers", query), [], query);
  assert.deepEqual(await rows("triggers", "hall banana"), []);
  assert.deepEqual(await rows("triggers", "hall above 5"), []);
});
