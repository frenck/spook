import assert from "node:assert/strict";
import test from "node:test";
import { project } from "../../../src/editor/configuration/project.ts";

function load(scripts: string, automations: string) {
  const files: Record<string, string> = {
    "configuration.yaml":
      "script: !include scripts.yaml\nautomation: !include automations.yaml",
    "scripts.yaml": scripts,
    "automations.yaml": automations,
  };
  return project({
    read: async (path) => files[path],
    list: async () =>
      Object.keys(files).map((name) => ({ name, directory: false })),
  });
}

test("group repeated calls by owner with exact ranges and follow nested calls", async () => {
  const automations = `- alias: Dawn
  actions:
    - action: script.wake
    - if: []
      then:
        - action: script.turn_on
          target:
            entity_id: [script.wake, script.missing]
- alias: Dusk
  actions:
    - service: script.wake
`.replaceAll("\n", "\r\n");
  const scripts = `wake:
  alias: Morning
  sequence:
    - action: script.lights
lights:
  sequence:
    - action: script.lights
`;
  const data = await load(scripts, automations);
  const calls = data.calls();
  assert.equal(calls, data.calls());
  const wake = calls.at("scripts.yaml", scripts.indexOf("Morning"))!;
  assert.equal(wake.name, "Morning");
  assert.equal(
    calls.at("automations.yaml", automations.indexOf("script.wake")),
    wake,
  );
  const incoming = calls.incoming.get(wake)!;
  assert.deepEqual(
    [...incoming].map(([owner, sites]) => [owner.name, sites.length]),
    [
      ["Dawn", 2],
      ["Dusk", 1],
    ],
  );
  for (const sites of incoming.values())
    for (const { from, to } of sites)
      assert.equal(
        automations
          .split("\r\n")
          [from.line - 1].slice(from.col - 1, to.col - 1),
        "script.wake",
      );
  const lights = calls.at("scripts.yaml", scripts.indexOf("lights:"))!;
  assert.equal(calls.outgoing.get(wake)?.get(lights)?.length, 1);
  assert.equal(calls.outgoing.get(lights)?.get(lights)?.length, 1);
});

test("no guessed edges for stop actions, templates, unknown or ambiguous scripts", async () => {
  const data = await load(
    "wake:\n  sequence: []\n",
    `- alias: Stop
  actions:
    - action: script.turn_off
      target:
        entity_id: script.wake
    - action: "{{ 'script.wake' }}"
    - action: !secret script.wake
    - action: script.unknown`,
  );
  assert.equal(data.calls().outgoing.size, 0);
  const text =
    "script:\n  wake:\n    sequence: []\nscript extra:\n  wake:\n    sequence: []\nautomation:\n  alias: Test\n  actions:\n    - action: script.wake";
  const duplicate = await project({
    read: async () => text,
    list: async () => [{ name: "configuration.yaml", directory: false }],
  });
  assert.equal(duplicate.calls().incoming.size, 0);
  assert.equal(
    duplicate.calls().at("configuration.yaml", text.lastIndexOf("wake")),
    undefined,
  );
});
