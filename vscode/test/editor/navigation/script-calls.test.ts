import assert from "node:assert/strict";
import test from "node:test";

import { project } from "../../../src/editor/configuration/project.ts";
import { scriptIdentities } from "../../../src/editor/scripts/identities.ts";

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
  const lines = automations.split("\r\n");
  for (const sites of incoming.values())
    for (const { from, to } of sites)
      assert.equal(
        lines[from.line - 1].slice(from.col - 1, to.col - 1),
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

test("only entity slots follow registry renames, including selection on a non-call", async () => {
  const script = "wake:\n  sequence: []\nmorning:\n  sequence: []";
  const text = `- alias: Dawn
  actions:
    - action: script.morning
    - action: script.turn_on
      target:
        entity_id: script.morning
    - action: script.turn_off
      target:
        entity_id: script.morning`;
  const data = await load(script, text);
  const rename = {
    entity_id: "script.morning",
    script_key: "wake",
    ownership: "file",
  };
  const calls = data.calls(scriptIdentities([rename]));
  const dawn = calls.at("automations.yaml", text.indexOf("Dawn"))!;
  const wake = calls.at("scripts.yaml", script.indexOf("wake"))!;
  const morning = calls.at("scripts.yaml", script.indexOf("morning"))!;
  const first = text.indexOf("script.morning");
  const second = text.indexOf("script.morning", first + 1);
  assert.equal(calls.at("automations.yaml", first), morning);
  assert.equal(calls.at("automations.yaml", second), wake);
  assert.equal(
    calls.at("automations.yaml", text.lastIndexOf("script.morning")),
    wake,
  );
  assert.deepEqual(
    calls.outgoing
      .get(dawn)
      ?.get(wake)
      ?.map((site) => site.start),
    [second],
  );
  assert.deepEqual(
    calls.incoming
      .get(morning)
      ?.get(dawn)
      ?.map((site) => site.start),
    [first],
  );
  assert.equal(
    data.calls().at("automations.yaml", second)?.id,
    "script.morning",
  );
  for (const rows of [
    [],
    [rename, { ...rename, entity_id: "script.another" }],
  ]) {
    const ambiguous = data.calls(scriptIdentities(rows));
    assert.equal(ambiguous.at("automations.yaml", second), undefined);
    assert.equal(ambiguous.at("automations.yaml", first)?.id, "script.morning");
    assert.equal(ambiguous.outgoing.get(dawn)?.get(morning)?.length, 1);
  }
});

test("a package before or after the root automation keeps its calls", async () => {
  const inside = `homeassistant:
  packages:
    some:
      automation:
        alias: Inside
        actions:
          - action: script.wake
`;
  const outside = `automation:
  alias: Outside
  actions:
    - action: script.wake
`;
  const script = "script:\n  wake:\n    sequence: []\n";
  for (const parts of [
    [inside, outside, script],
    [script, outside, inside],
  ]) {
    const text = parts.join("");
    const data = await project({
      read: async () => text,
      list: async () => [{ name: "configuration.yaml", directory: false }],
    });
    const calls = data.calls();
    const wake = calls.at("configuration.yaml", text.indexOf("wake:"))!;
    const callers = [...calls.incoming.get(wake)!];
    assert.deepEqual(callers.map(([{ name }]) => name).sort(), [
      "Inside",
      "Outside",
    ]);
    for (const [caller, sites] of callers) {
      assert.equal(sites.length, 1);
      assert.equal(calls.outgoing.get(caller)?.get(wake)?.[0], sites[0]);
    }
  }
});
