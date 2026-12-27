import assert from "node:assert/strict";
import test from "node:test";

import {
  groupReloads,
  reloadTargets,
} from "../../../src/editor/operations/reloads.ts";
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

test("promote only matching advertised reloads once, preserving catalog order", () => {
  const targets = reloadTargets({
    ...services,
    frontend: { reload_themes: {} },
    rest_command: { reload: {} },
  });
  const original = structuredClone(targets);
  const groups = groupReloads(targets, [
    "rest_command",
    "script",
    "themes",
    "script",
    "timer",
  ]);
  assert.deepEqual(
    groups.map(({ label, targets }) => [
      label,
      targets.map((t) => t.domain + "." + t.service),
    ]),
    [
      [
        "For this YAML",
        ["script.reload", "frontend.reload_themes", "rest_command.reload"],
      ],
      ["Automations and scripts", ["automation.reload"]],
      ["Templates", ["homeassistant.reload_custom_templates"]],
      ["Core", ["homeassistant.reload_core_config"]],
      ["Everything", ["homeassistant.reload_all"]],
    ],
  );
  assert.deepEqual(targets, original);
});

test("core YAML only promotes core settings, never custom templates or reload all", () => {
  const targets = reloadTargets(services);
  for (const domain of [
    "homeassistant",
    "customize",
    "customize_glob",
    "customize_domain",
  ]) {
    const [first] = groupReloads(targets, [domain]);
    assert.equal(first.label, "For this YAML");
    assert.deepEqual(
      first.targets.map((t) => t.service),
      ["reload_core_config"],
    );
  }
});

test("unknown or unavailable reloads keep the unmodified picker without an empty first group", () => {
  const targets = reloadTargets({
    ...services,
    frontend: { reload_themes: {} },
  });
  for (const domains of [
    [],
    [
      "frontend",
      "custom_templates",
      "automation kitchen",
      "scene",
      "reload_all",
    ],
  ]) {
    const groups = groupReloads([...targets, ...targets], domains);
    assert.deepEqual(
      groups.map((g) => g.label),
      ["Automations and scripts", "Templates", "Themes", "Core", "Everything"],
    );
    assert.deepEqual(
      groups.flatMap((g) => g.targets),
      targets,
    );
  }
  assert.deepEqual(groupReloads([], ["script"]), []);
});
