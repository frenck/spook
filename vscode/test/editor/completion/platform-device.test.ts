import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { automationPosition } from "../../../src/editor/completion/platform-position.ts";
import { suggestions } from "../../../src/editor/completion/suggestions.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

const remote = {
  device_id: "remote",
  domain: "mqtt",
  platform: "device",
  type: "press",
  subtype: "on",
};
const draft =
  "triggers:\n  - trigger: device\n    device_id: remote\n    type: |";

function fixture(response: unknown, disabled = false) {
  const requests: unknown[] = [];
  const data = homeData(
    {
      async request<T>(type: string, args?: Record<string, unknown>) {
        requests.push([type, args]);
        if (type === "spook/editor/target_registry")
          return {
            devices: [{ id: "remote", disabled }],
            entities: [],
            areas: [],
            floors: [],
            labels: [],
          } as T;
        return response as T;
      },
    },
    ["target.registry"],
  );
  async function complete(input = draft) {
    const text = input.replace("|", "");
    const span = automationPosition(text, input.indexOf("|"));
    if (!span) return [];
    return (await suggestions(data, span, text[span.start - 1])).map(
      (item) => item.insertText,
    );
  }
  return { requests, complete, data };
}

test("device trigger type and subtype use only compatible advertised combinations and share requests", async () => {
  const { complete, requests } = fixture([
    remote,
    remote,
    { ...remote, subtype: "1" },
    { ...remote, type: "release", subtype: "off" },
    { ...remote, device_id: "elsewhere", type: "bad" },
    { ...remote, type: "{{ unsafe }}" },
    { ...remote, type: "other", domain: "light" },
    null,
  ]);
  const start =
    "sequence:\n  - wait_for_trigger:\n      - platform: device\n        device_id: remote\n        domain: mqtt\n        ";
  assert.deepEqual(await complete(start + "type: |"), ["press", "release"]);
  assert.deepEqual(await complete(start + "subtype: off\n        type: |"), [
    "release",
  ]);
  assert.deepEqual(await complete(start + "type: press\n        subtype: |"), [
    '"on"',
    '"1"',
  ]);
  assert.deepEqual(
    await complete(start + "type: press\n        subtype: 'o|' # keep"),
    ["on", "1"],
  );
  assert.deepEqual(requests, [
    ["spook/editor/target_registry", undefined],
    ["device_automation/trigger/list", { device_id: "remote" }],
  ]);
});

test("nested device conditions request their own list and respect entity constraints", async () => {
  const condition = {
    condition: "device",
    device_id: "remote",
    domain: "light",
    type: "is_on",
    entity_id: "abc",
  };
  const { complete, requests } = fixture([
    condition,
    { ...condition, entity_id: "def", type: "is_off" },
    remote,
  ]);
  assert.deepEqual(
    await complete(
      "conditions:\n  - or:\n      - condition: device\n        device_id: remote\n        entity_id: abc\n        type: |",
    ),
    ["is_on"],
  );
  assert.deepEqual(requests.at(-1), [
    "device_automation/condition/list",
    { device_id: "remote" },
  ]);
});

test("unsafe selectors, malformed or ambiguous rows and unknown devices never send identifiers", async () => {
  const { complete, requests } = fixture([remote]);
  for (const id of [
    "!secret remote",
    "'{{ remote }}'",
    "[remote]",
    "&id remote",
    "*id",
    "remote\n    domain: !input name",
    "remote\n    device_id: remote",
    "remote\n    platform: device",
    "remote\n    <<: *base",
  ])
    assert.deepEqual(await complete(draft.replace("remote", id)), []);
  assert.deepEqual(await complete(draft.replace("type: |", "type: [|]")), []);
  assert.deepEqual(
    await complete(draft.replace("triggers:", "triggers: &shared")),
    [],
  );
  assert.deepEqual(requests, []);
  assert.deepEqual(await complete(draft.replace("remote", "unknown")), []);
  assert.equal(requests.length, 1);
  const disabled = fixture([remote], true);
  assert.deepEqual(await disabled.complete(), []);
  assert.equal(disabled.requests.length, 1);
});

test("invalidated or disposed lists cannot supply suggestions, denied requests are quiet", async () => {
  for (const dispose of [true, false]) {
    let finish!: (value: unknown) => void;
    const { complete, data, requests } = fixture(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const pending = complete();
    await setImmediate();
    assert.equal(requests.length, 2);
    if (dispose) data.platforms.dispose();
    else data.invalidateTargets();
    finish([remote]);
    assert.deepEqual(await pending, []);
    assert.deepEqual(await complete(), dispose ? [] : ["press"]);
    assert.equal(requests.length, dispose ? 2 : 4);
  }
  const denied = fixture(Promise.reject(new Error("unauthorized")));
  assert.deepEqual(await denied.complete(), []);
});

test("registry changes before lookup finishes prevent even a stale list request", async () => {
  const { data, requests, complete } = fixture([remote]);
  const pending = complete();
  data.invalidateTargets();
  assert.deepEqual(await pending, []);
  assert.deepEqual(requests, [["spook/editor/target_registry", undefined]]);
});
