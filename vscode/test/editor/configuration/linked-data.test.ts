import assert from "node:assert/strict";
import test from "node:test";

import { automationPosition } from "../../../src/editor/completion/platform-position.ts";
import { suggestions } from "../../../src/editor/completion/suggestions.ts";
import { linkedData } from "../../../src/editor/configuration/linked-data.ts";
import { sections } from "../../../src/editor/configuration/sections.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

function fixture() {
  const calls: unknown[] = [];
  const home = homeData(
    {
      async request<T>(type: string, args?: unknown) {
        if (args) calls.push(args);
        if (type === "get_services") return { light: { turn_on: {} } } as T;
        if (type === "spook/editor/platform_schema")
          return { platforms: ["state"] } as T;
        if (type === "spook/editor/icons") return { "mdi:lamp": [] } as T;
        return {} as T;
      },
    },
    ["icons.catalog", "action.schema", "platform.schema"],
  );
  return { calls, data: linkedData(home) };
}

test("unadvertised local identifiers never become detail requests", async () => {
  const { data, calls } = fixture();
  await data.schema("private.operation");
  await data.platforms.schema("trigger", "private");
  await data.icons?.(["private:icon"]);
  assert.deepEqual(calls, [{ kind: "trigger" }]);
  await data.schema("light.turn_on");
  await data.platforms.schema("trigger", "state");
  await data.icons?.(["private:icon", "hass:lamp"]);
  assert.deepEqual(calls.slice(1), [
    { action: "light.turn_on" },
    { kind: "trigger", platform: "state" },
    { names: ["mdi:lamp"] },
  ]);
});

test("completion edits only the selected script in a package", async () => {
  const text =
    "script:\n  first:\n    sequence: []\n  evening:\n    alias: Evening 👻\n    sequence:\n      - action: light.tu\n";
  const { data, calls } = fixture();
  const [, section] = sections(text, undefined);
  const position = automationPosition(
    section.text,
    text.indexOf("light.tu") + 8 - section.start,
  );
  assert.ok(position);
  const [item] = await suggestions(data, position, "");
  assert.equal(item.label, "light.turn_on");
  assert.equal(
    text.slice(section.start + position.start, section.start + position.end),
    "light.tu",
  );
  assert.deepEqual(calls, []);
});
