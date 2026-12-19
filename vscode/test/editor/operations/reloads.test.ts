import assert from "node:assert/strict";
import test from "node:test";
import { reloadTargets } from "../../../src/editor/operations/reloads.ts";
import { services } from "./fixtures.ts";

function names(value: unknown) {
  return reloadTargets(value).map(
    (target) => `${target.domain}.${target.service}`,
  );
}

test("only the reloads a home advertises are offered", () => {
  assert.deepEqual(names(services), [
    "automation.reload",
    "script.reload",
    "homeassistant.reload_custom_templates",
    "homeassistant.reload_core_config",
    "homeassistant.reload_all",
  ]);
  assert.deepEqual(names({ automation: { reload: {} } }), [
    "automation.reload",
  ]);
});

test("restart, stop and reloads that need input are never offered", () => {
  const offered = names(services);
  for (const service of [
    "restart",
    "stop",
    "check_config",
    "reload_config_entry",
  ])
    assert.ok(!offered.includes(`homeassistant.${service}`), service);
});

test("an integration with a standard reload is offered under its domain", () => {
  const [target] = reloadTargets({
    rest_command: { reload: {} },
    shell_command: { run: {} },
  });
  assert.equal(target?.label, "Rest command integration");
  assert.equal(target?.group, "Integrations");
  assert.equal(target?.broad, false);
});

test("helpers, scenes, templates and themes are grouped", () => {
  const groups = Object.fromEntries(
    reloadTargets({
      input_boolean: { reload: {} },
      scene: { reload: {} },
      template: { reload: {} },
      frontend: { reload_themes: {} },
    }).map((target) => [target.domain, target.group]),
  );
  assert.deepEqual(groups, {
    scene: "Scenes",
    template: "Templates",
    input_boolean: "Helpers",
    frontend: "Themes",
  });
});

test("only reload all is broad, and it comes last", () => {
  const targets = reloadTargets(services);
  assert.deepEqual(
    targets.filter((target) => target.broad).map((target) => target.service),
    ["reload_all"],
  );
  assert.equal(targets.at(-1)?.service, "reload_all");
});

test("unexpected shapes offer nothing and do not throw", () => {
  for (const value of [
    undefined,
    null,
    [],
    "services",
    { "Bad Domain": { reload: {} } },
  ])
    assert.deepEqual(reloadTargets(value), []);
  assert.deepEqual(names({ automation: null, script: [] }), []);
});
