import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import { preserveBlueprintDefaults } from "../../../src/editor/blueprints/submission.ts";
import { parseDraft } from "../../../src/editor/drafts/draft.ts";
import { entitySubmission } from "../../../src/editor/drafts/first-save.ts";

const instance = `alias: Hallway
description: My lights
use_blueprint:
  path: test/light.yaml
  input:
`;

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
  const result = await entitySubmission(
    remote,
    "automation",
    instance + "    enabled: false\n    delay: 0\n    dim:\n",
  );
  assert.deepEqual(result, {
    name: "Hallway",
    config: {
      alias: "Hallway",
      description: "My lights",
      use_blueprint: {
        path: "test/light.yaml",
        input: { enabled: false, delay: 0 },
      },
    },
  });
  assert.deepEqual(calls, [["blueprint/list", { domain: "automation" }]]);
});

test("preserve an explicit startup state on a new blueprint automation", async () => {
  const { remote } = home();
  for (const state of [false, true]) {
    const { config } = await entitySubmission(
      remote,
      "automation",
      `initial_state: ${state}\n` +
        instance +
        "    enabled: false\n    delay: 0\n",
    );
    assert.equal(config.initial_state, state);
  }
});

test("blank placeholders restore visibility defaults before checking required fields by name", async () => {
  const { remote } = home();
  await assert.rejects(
    entitySubmission(
      remote,
      "script",
      instance + "    enabled:\n    light: null\n",
    ),
    /Hall light, Delay in seconds/,
  );
  const { config } = await entitySubmission(
    remote,
    "script",
    instance + "    light: light.hall\n    delay: 2\n    enabled: ~\n",
  );
  assert.deepEqual(config.use_blueprint, {
    path: "test/light.yaml",
    input: { light: "light.hall", delay: 2 },
  });
  assert.ok(!("initial_state" in config));
});

test("check the fresh definition and installed path on every attempt", async () => {
  const { remote, input, calls } = home();
  const text = instance + "    enabled: false\n    delay: 10\n";
  await entitySubmission(remote, "script", text);
  input.extra = { name: "New input" };
  await assert.rejects(entitySubmission(remote, "script", text), /New input/);
  await assert.rejects(
    entitySubmission(remote, "script", text.replace("light.yaml", "gone.yaml")),
    /installed/,
  );
  assert.equal(calls.length, 3);
});

test("reject invalid drafts before contacting the home", async () => {
  const { remote, calls } = home();
  for (const text of [
    instance.replace("Hallway", "' '"),
    instance.replace("alias: Hallway", ""),
    instance.replace("path: test/light.yaml", "path:"),
    instance + "    - unexpected\n",
    "id: managed\n" + instance,
    "alias: [",
  ])
    await assert.rejects(entitySubmission(remote, "automation", text));
  assert.deepEqual(calls, []);
});

test("later edits preserve existing and newly typed explicit nulls", async () => {
  const { remote } = home();
  const original = instance + "    enabled: false\n    delay: 0\n    dim:\n";
  const { config } = await entitySubmission(remote, "script", original);
  for (const suffix of ["", " null", " ~", " 0"]) {
    const text = original.replace("dim:", "dim:" + suffix);
    const use = parseDraft(text).use_blueprint;
    preserveBlueprintDefaults(use, config.use_blueprint, original, text);
    assert.deepEqual(use, {
      path: "test/light.yaml",
      input: {
        enabled: false,
        delay: 0,
        ...(suffix ? { dim: suffix === " 0" ? 0 : null } : {}),
      },
    });
  }
  const saved = parseDraft(original).use_blueprint;
  const use = parseDraft(original).use_blueprint;
  preserveBlueprintDefaults(use, saved, original, original);
  assert.deepEqual(use, saved);
});
