import assert from "node:assert/strict";
import test from "node:test";
import { configurationKey } from "../../../../src/editor/configuration/authoring/configuration-key.ts";
import { documentationUrl } from "../../../../src/editor/home/documentation.ts";

function hover(source: string, key: string, docs: string) {
  const match = configurationKey(source, source.indexOf(key) + 1);
  assert.ok(match, key);
  assert.equal(source.slice(match.start, match.end), key);
  const { card } = match;
  assert.equal(card.kind, "field");
  assert.ok(card.title && card.description);
  assert.equal(card.docs, docs);
  assert.equal(
    documentationUrl(card.docs),
    "https://www.home-assistant.io" + docs,
  );
  return card;
}

test("explain root sections with links to the relevant documentation", () => {
  for (const domain of [
    "homeassistant",
    "default_config",
    "script",
    "scene",
    "template",
    "frontend",
    "recorder",
    "http",
    "logger",
    "group",
    "input_boolean",
    "input_button",
    "input_datetime",
    "input_number",
    "input_select",
    "input_text",
    "timer",
    "counter",
  ])
    hover(domain + ":", domain, "/integrations/" + domain + "/");
  hover("lovelace: {}", "lovelace", "/dashboards/dashboards/");
});

test("use the whole labeled or quoted YAML key without reflecting user data", () => {
  const text = `# 👻\r\nautomation private: !include private.yaml\r\n"automation upstairs": []\r\n`;
  for (const key of ["automation private", '"automation upstairs"']) {
    const card = hover(text, key, "/docs/automation/yaml/");
    assert.equal(card.title, "Automations");
    assert.doesNotMatch(JSON.stringify(card), /private|upstairs/);
    const end = text.indexOf(key) + key.length;
    assert.equal(configurationKey(text, end - 1)?.start, text.indexOf(key));
    assert.equal(configurationKey(text, end), undefined);
  }
  for (const value of ["!include", "private.yaml", "#"])
    assert.equal(configurationKey(text, text.indexOf(value)), undefined);
});

test("explain only direct settings of a recognized section", () => {
  const source = `homeassistant:
  name: !secret private_house
  time_zone: Europe/Amsterdam
  packages: !include_dir_named packages
frontend: {themes: {}}
recorder:
  db_url: !secret private_database
logger: {default: warning}
lovelace:
  dashboards: {}
http:
  trusted_proxies: []
`;
  for (const [key, domain] of [
    ["name", "homeassistant"],
    ["time_zone", "homeassistant"],
    ["themes", "frontend"],
    ["db_url", "recorder"],
    ["default", "logger"],
    ["trusted_proxies", "http"],
  ]) {
    const card = hover(source, key, `/integrations/${domain}/`);
    assert.doesNotMatch(JSON.stringify(card), /private_house|private_database/);
  }
  hover(source, "packages", "/docs/configuration/packages/");
  hover(source, "dashboards", "/dashboards/dashboards/");
});

test("ignore unknown keys, comments, values, malformed YAML and unrelated children", () => {
  for (const source of [
    "# ⌖automation: []",
    "x: ⌖automation",
    "- ⌖automation: []",
    "script:\n  ⌖automation: {}",
    "homeassistant:\n  customize:\n    ⌖name: fake",
    "homeassistant: {⌖name extra: test}",
    "scene: [{⌖name: test}]",
    "⌖automation_extra: []",
    "⌖constructor: {}",
    "homeassistant: {⌖__proto__: {}}",
    "⌖script: [",
    "!secret ⌖name: test",
  ])
    assert.equal(
      configurationKey(source.replace("⌖", ""), source.indexOf("⌖")),
      undefined,
      source,
    );
});
