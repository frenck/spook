import assert from "node:assert/strict";
import test from "node:test";

import {
  configurationKey,
  configurationSuggestions,
} from "../../../../src/editor/configuration/authoring/configuration-key.ts";

function suggestions(source: string, area = "root") {
  return configurationSuggestions(
    source.replace("⌖", ""),
    source.indexOf("⌖"),
    area,
  ).map(({ key }) => key);
}

test("offer recorder retention keys in an empty or partly typed section", () => {
  const keys = suggestions("recorder:\n  ⌖");
  assert.ok(keys.includes("auto_purge"));
  assert.ok(keys.includes("purge_keep_days"));

  const partial = suggestions("recorder:\n  auto⌖");
  assert.ok(partial.includes("auto_purge"));
});

test("leave out a recorder key that is already specified", () => {
  const keys = suggestions("recorder:\n  auto_purge: true\n  ⌖");
  assert.ok(!keys.includes("auto_purge"));
  assert.ok(keys.includes("purge_keep_days"));
});

test("hover recorder keys with the Recorder documentation", () => {
  const text = "recorder:\n  auto_purge: true\n  purge_keep_days: 7\n";
  for (const key of ["recorder", "auto_purge", "purge_keep_days"]) {
    const match = configurationKey(text, text.indexOf(key) + 1);
    assert.ok(match, key);
    assert.equal(match.card.docs, "/integrations/recorder/", key);
  }
});

test("show port bounds in both HTTP and generated field descriptions", () => {
  for (const text of [
    "http:\n  server_port: 8123\n",
    "debugpy:\n  port: 5678\n",
  ]) {
    const match = configurationKey(text, text.indexOf("port") + 1);
    assert.ok(match?.card.description);
    assert.match(match.card.description, /port \(1 to 65535\)/);
  }
});

test("offer recorder settings under a labeled integration in a package", () => {
  const text = "recorder test:\n  auto_purge: true\n  purge_keep_days: 7\n";

  const keys = suggestions("recorder test:\n  ⌖", "package");
  assert.ok(keys.includes("auto_purge"));
  assert.ok(keys.includes("commit_interval"));

  const remaining = suggestions(
    "recorder test:\n  auto_purge: true\n  ⌖",
    "package",
  );
  assert.ok(!remaining.includes("auto_purge"));

  const label = configurationKey(
    text,
    text.indexOf("recorder test") + 1,
    "package",
  );
  assert.ok(label);
  assert.equal(label.card.docs, "/integrations/recorder/");

  const setting = configurationKey(
    text,
    text.indexOf("auto_purge") + 1,
    "package",
  );
  assert.ok(setting);
  assert.equal(setting.card.docs, "/integrations/recorder/");
});

test("offer url and method for a named rest command", () => {
  const text =
    "rest_command:\n  notify_door:\n    url: https://example.com/hook\n    method: post\n";
  for (const key of ["url", "method"]) {
    const match = configurationKey(text, text.indexOf(key) + 1);
    assert.ok(match, key);
    assert.equal(match.card.docs, "/integrations/rest_command/", key);
  }

  const keys = suggestions("rest_command:\n  notify_door:\n    ⌖");
  assert.ok(keys.includes("url"));
  assert.ok(keys.includes("method"));
});

test("leave out the url of a named rest command that already sets it", () => {
  const keys = suggestions(
    "rest_command:\n  notify_door:\n    url: https://example.com/hook\n    ⌖",
  );
  assert.ok(!keys.includes("url"));
  assert.ok(keys.includes("method"));
});

test("offer no keys inside automations", () => {
  assert.deepEqual(suggestions("automation:\n  - ⌖"), []);
  assert.deepEqual(suggestions("automation:\n  - alias: Porch\n    ⌖"), []);
  assert.deepEqual(
    suggestions("automation:\n  - alias: Porch\n    action:\n      - ⌖"),
    [],
  );
});

test("do not treat a nested recorder key in an automation as a section", () => {
  assert.deepEqual(
    suggestions("automation:\n  - alias: Porch\n    recorder:\n      ⌖"),
    [],
  );
  assert.deepEqual(suggestions("automation:\n  recorder:\n    ⌖"), []);
});

test("platform fields depend on the exact built-in platform", () => {
  const keys = suggestions("sensor:\n  - platform: statistics\n    ⌖");
  assert.ok(keys.includes("state_characteristic"));
  assert.ok(!keys.includes("platform"));
  assert.deepEqual(suggestions("sensor:\n  - platform: my_custom\n    ⌖"), []);
  assert.ok(
    suggestions("  - platform: rest\n    ⌖", "sensor").includes("resource"),
  );
  assert.ok(
    suggestions(
      "rest:\n  - resource: https://example.org\n    sensor:\n      - ⌖",
    ).includes("value_template"),
  );
});

test("suggest nested MQTT keys and omit obsolete options", () => {
  const keys = suggestions(
    "mqtt:\n  - sensor:\n      state_topic: test\n      ⌖",
  );
  assert.ok(keys.includes("value_template"));
  assert.ok(!keys.includes("state_topic"));
  assert.ok(!keys.includes("command_topic"));
  assert.ok(!suggestions("recorder:\n  ⌖").includes("purge_interval"));
  assert.ok(!suggestions("http:\n  ⌖").includes("base_url"));
});
