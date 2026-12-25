import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import {
  platformDetails,
  platformSnippet,
} from "../../../src/editor/actions/platform-insertion.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

function home() {
  const schemas: unknown[] = [];
  const data = homeData(
    {
      async subscribe(_, __, listener) {
        listener({
          "light.turned_on": {
            target: { entity: [{}] },
            fields: {
              behavior: { required: true, example: "${1:bad}" },
              "unsafe:$1": { required: true },
              on: { required: true },
              optional: {},
            },
          },
          "light.is_on": { target: { entity: [{}] } },
          "custom.ready": { fields: { count: { required: true } } },
        });
        return () => {};
      },
      async request<T>(type: string, args?: Record<string, unknown>) {
        assert.equal(type, "spook/editor/platform_schema");
        if (!args?.platform) return { platforms: ["state"] } as T;
        schemas.push(args.platform);
        if (args.platform !== "state") return { schema: {} } as T;
        const required =
          args.kind === "trigger"
            ? ["trigger", "platform", "entity_id"]
            : ["condition", "entity_id", "state"];
        return {
          schema: {
            properties: Object.fromEntries(required.map((key) => [key, {}])),
            required,
          },
        } as T;
      },
    },
    ["platform.schema"],
  );
  return { data, schemas };
}

const slot = { prefix: "\n  ", indent: "  " };

test("classic platforms keep required fields beside a single discriminator", async () => {
  const { data } = home();
  for (const scope of ["trigger", "condition"] as const) {
    const details = await platformDetails(data, scope, "state");
    assert.ok(details);
    const yaml = scope + "s:" + platformSnippet(details, slot);
    assert.deepEqual(parse(yaml), {
      [scope + "s"]: [
        scope === "trigger"
          ? { trigger: "state", entity_id: "$1" }
          : { condition: "state", entity_id: "$1", state: "$2" },
      ],
    });
  }
});

test("dotted triggers put target first and quote required option keys", async () => {
  const details = await platformDetails(
    home().data,
    "trigger",
    "light.turned_on",
  );
  assert.ok(details);
  assert.equal(
    platformSnippet(details, slot),
    `
  - trigger: light.turned_on
    target:
      entity_id: $1
    options:
      behavior: $2
      "on": $3`,
  );
});

test("omit absent targets and empty options", async () => {
  const { data } = home();
  const light = await platformDetails(data, "condition", "light.is_on");
  const ready = await platformDetails(data, "condition", "custom.ready");
  assert.ok(light && ready);
  assert.deepEqual(
    parse(
      "conditions:" +
        platformSnippet(light, slot) +
        platformSnippet(ready, slot),
    ),
    {
      conditions: [
        { condition: "light.is_on", target: { entity_id: "$1" } },
        { condition: "custom.ready", options: { count: "$1" } },
      ],
    },
  );
});

test("unknown platforms never request a schema", async () => {
  const { data, schemas } = home();
  assert.equal(
    await platformDetails(data, "condition", "missing.id"),
    undefined,
  );
  assert.deepEqual(schemas, []);
});
