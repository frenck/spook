import assert from "node:assert/strict";
import test from "node:test";

import { platformGroups } from "../../../src/editor/actions/platform-model.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

test("group classic and translated integration triggers from the same home", async () => {
  const calls: string[] = [];
  let update!: (event: unknown) => void;
  const data = homeData(
    {
      async request<T>(type: string, fields?: Record<string, unknown>) {
        calls.push(type);
        if (type === "frontend/get_translations")
          return {
            resources: {
              "component.light.title": "Verlichting",
              "component.light.triggers.on.name": "Aangezet",
              "component.light.triggers.on.description": "Een lamp gaat aan",
              "component.light.triggers.off.name": "Uitgezet",
            },
          } as T;
        assert.deepEqual(fields, { kind: "trigger" });
        return { platforms: ["time_pattern", "numeric_state"] } as T;
      },
      async subscribe(type, _, listener) {
        assert.equal(type, "trigger_platforms/subscribe");
        update = listener;
        listener({ "light.on": {}, "light.invalid.id": {} });
        return () => {};
      },
    },
    ["platform.schema"],
    "nl",
  );
  const groups = await platformGroups(data, "trigger");
  assert.deepEqual(
    groups.map((group) => [group.name, group.actions.map((item) => item.name)]),
    [
      ["Built-in", ["Numeric state", "Time pattern"]],
      ["Verlichting", ["Aangezet"]],
    ],
  );
  assert.equal(
    (await platformGroups(data, "trigger", "built-in numeric_state"))[0]
      .actions[0].id,
    "numeric_state",
  );
  assert.equal(
    (await platformGroups(data, "trigger", "verlichting light lamp"))[0]
      .actions[0].id,
    "light.on",
  );
  update({ "light.off": {} });
  assert.equal(
    (await platformGroups(data, "trigger", "uitgezet"))[0].actions[0].id,
    "light.off",
  );
  assert.equal(calls.length, 3);
  data.platforms.dispose();
  assert.deepEqual(await platformGroups(data, "trigger"), []);
});

test("conditions use their own live catalog even without schema support", async () => {
  const data = homeData({
    async request() {
      throw new Error("No translations");
    },
    async subscribe(type, _, listener) {
      assert.equal(type, "condition_platforms/subscribe");
      listener({
        "my_domain.is_ready": { name: 42, description: false },
        "my_domain.is_off": { name: "Off" },
      });
      return () => {};
    },
  });
  const groups = await platformGroups(data, "condition", "my_domain ready");
  assert.equal(groups[0].name, "My domain");
  assert.equal(groups[0].actions[0].name, "Is ready");
  assert.equal(groups[0].actions[0].description, undefined);
  assert.deepEqual(await platformGroups(data, "condition", "unknown"), []);
});
