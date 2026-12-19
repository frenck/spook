import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import { blueprintSubmission } from "../../../src/editor/blueprints/submission.ts";

const automation = `alias: Hallway
initial_state: false
description: My lights
use_blueprint:
  path: test/light.yaml
  input:
`;
const script = automation.replace("initial_state: false\n", "");

function home() {
  const calls: unknown[] = [];
  const input: Record<string, unknown> = {
    enabled: { name: "Enable lights", default: true },
    light: { name: "Hall light", visible: { field: "enabled", value: true } },
    delay: { name: "Delay in seconds" },
    dim: { name: "Brightness", default: 15 },
    hidden: { visible: false },
  };
  const remote = {
    client: {
      async request(type: string, fields: { domain: string }) {
        calls.push([type, fields]);
        assert.equal(type, "blueprint/list");
        return {
          "test/light.yaml": {
            metadata: { name: "Lighting", domain: fields.domain, input },
          },
        };
      },
    },
  } as unknown as Remote;
  return { remote, calls, input };
}

test("validate a new automation without writing and preserve false and zero", async () => {
  const { remote, calls } = home();
  const result = await blueprintSubmission(
    remote,
    "automation",
    automation + "    enabled: false\n    delay: 0\n    dim:\n",
  );
  assert.deepEqual(result, {
    name: "Hallway",
    config: {
      alias: "Hallway",
      initial_state: false,
      description: "My lights",
      use_blueprint: {
        path: "test/light.yaml",
        input: { enabled: false, delay: 0 },
      },
    },
  });
  assert.deepEqual(calls, [["blueprint/list", { domain: "automation" }]]);
});

test("blank placeholders restore visibility defaults before checking required fields by name", async () => {
  const { remote } = home();
  await assert.rejects(
    blueprintSubmission(
      remote,
      "script",
      script + "    enabled:\n    light: null\n",
    ),
    /Hall light, Delay in seconds/,
  );
  const { config } = await blueprintSubmission(
    remote,
    "script",
    script + "    light: light.hall\n    delay: 2\n    enabled: ~\n",
  );
  assert.deepEqual(config.use_blueprint, {
    path: "test/light.yaml",
    input: { light: "light.hall", delay: 2 },
  });
  assert.ok(!("initial_state" in config));
});

test("check the fresh definition and installed path on every attempt", async () => {
  const { remote, input, calls } = home();
  const text = script + "    enabled: false\n    delay: 10\n";
  await blueprintSubmission(remote, "script", text);
  input.extra = { name: "New input" };
  await assert.rejects(
    blueprintSubmission(remote, "script", text),
    /New input/,
  );
  await assert.rejects(
    blueprintSubmission(
      remote,
      "script",
      text.replace("light.yaml", "gone.yaml"),
    ),
    /installed/,
  );
  assert.equal(calls.length, 3);
});

test("reject invalid drafts before contacting the home", async () => {
  const { remote, calls } = home();
  for (const text of [
    script,
    automation.replace("false", "true"),
    automation.replace("false", "'false'"),
    automation.replace("Hallway", "' '"),
    automation.replace("alias: Hallway", ""),
    automation.replace("path: test/light.yaml", "path:"),
    automation + "    - unexpected\n",
    "id: managed\n" + automation,
    "alias: [",
  ])
    await assert.rejects(blueprintSubmission(remote, "automation", text));
  assert.deepEqual(calls, []);
});
