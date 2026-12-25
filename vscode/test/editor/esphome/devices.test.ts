import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import { devices } from "../../../src/editor/esphome/devices.ts";

const id = "a".repeat(32);
const other = "b".repeat(32);

async function catalog(
  nodes: Record<string, string>,
  builders: Record<string, string>,
) {
  return devices({
    client: { request: async () => ({ nodes, builders }) },
  } as unknown as Remote);
}

test("only verified devices can lead to a Device Builder app", async () => {
  const match = await catalog(
    { [id]: "office" },
    { [id]: "5c53de3b_esphome", [other]: "other_slug" },
  );
  assert.deepEqual([...match!.builders], [[id, "5c53de3b_esphome"]]);
  for (const slug of [
    "https://example.com",
    "evil_app/../logout",
    "addon_slug?redirect=1",
    "addon_name#section",
  ]) {
    assert.equal(
      (await catalog({ [id]: "office" }, { [id]: slug }))!.builders.size,
      0,
    );
  }
  assert.equal(
    await catalog({ [id]: "office", [other]: "office" }, {}),
    undefined,
  );
});
