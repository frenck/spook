import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export function installBlueprint(config) {
  const directory = join(config, "blueprints/automation/test");
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "porch.yaml"),
    `blueprint:
  name: Porch motion
  domain: automation
  input:
    motion_sensor:
      name: Motion sensor
      selector:
        entity:
          filter:
            - domain: input_boolean
    delay:
      name: Delay
      default: 5
      selector:
        number:
          min: 0
          max: 60
          unit_of_measurement: seconds
triggers:
  - trigger: state
    entity_id: !input motion_sensor
    to: "on"
    for:
      seconds: !input delay
actions: []
`,
  );
}

export async function verifyBlueprint(home, created, description) {
  assert.match(home.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  async function get(path) {
    const response = await fetch(home.url + "/api/" + path, {
      headers: { Authorization: "Bearer " + home.token },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    assert.ok(response.ok, "Blueprint check failed (" + response.status + ")");
    return response.json();
  }

  const deadline = Date.now() + 15000;
  do {
    const states = await get("states");
    const matches = states.filter(
      ({ entity_id, attributes }) =>
        entity_id.startsWith("automation.") &&
        (attributes.friendly_name === "Porch motion" ||
          /^automation\.porch_motion(?:_\d+)?$/.test(entity_id)),
    );
    if (!created) {
      assert.equal(
        matches.length,
        0,
        "Blueprint instance was published before save",
      );
      return true;
    }
    if (matches.length) {
      assert.equal(
        matches.length,
        1,
        "Expected exactly one Porch motion automation",
      );
      const id = matches[0].attributes.id;
      assert.ok(typeof id === "string" && id.length);
      const saved = await get(
        "config/automation/config/" + encodeURIComponent(id),
      );
      if (description && saved.description !== description) {
        await delay(150);
        continue;
      }
      assert.equal(saved.alias, "Porch motion");
      assert.equal(saved.use_blueprint.path, "test/porch.yaml");
      assert.deepEqual(saved.use_blueprint.input, {
        motion_sensor: "input_boolean.hallway_motion",
      });
      return true;
    }
    await delay(150);
  } while (Date.now() < deadline);
  assert.fail("Porch motion did not appear after save");
}
