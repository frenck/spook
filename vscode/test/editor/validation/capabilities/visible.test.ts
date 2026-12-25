import assert from "node:assert/strict";
import test from "node:test";

import type { TextDocument } from "vscode";

import type { Remote } from "../../../../src/connection/session.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import { visibleCapabilities } from "../../../../src/editor/validation/capabilities/visible.ts";

test("split editors share one filtered feed and release hidden or disconnected targets", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = {} as TextDocument;
  const second = {} as TextDocument;
  const docs = new Set([first, second]);
  const events: string[] = [];
  let send!: (patch: unknown) => void;
  const remote = {
    client: {
      async subscribe(
        _: string,
        fields: { entity_ids: string[] },
        listener: typeof send,
      ) {
        events.push(fields.entity_ids.join(","));
        send = listener;
        return () => events.push("stop");
      },
    },
  } as unknown as Remote;
  const data = {
    invalidateEntities() {
      events.push("invalidate");
    },
  } as unknown as HomeData;
  const follow = visibleCapabilities(
    () => remote,
    () => docs,
    () => events.push("refresh"),
  );
  const desk = { id: "light.desk", state: "on", supportedFeatures: 4 };
  const hall = { id: "light.hall", state: "off" };
  follow.set(first, data, [desk]);
  await Promise.resolve();
  follow.set(second, data, [desk, hall]);
  await Promise.resolve();
  assert.deepEqual(events, ["light.desk", "stop", "light.desk,light.hall"]);
  send({
    a: {
      "light.desk": { s: "off", a: { supported_features: 4 } },
      "light.hall": { s: "on" },
    },
  });
  t.mock.timers.tick(150);
  assert.equal(events.length, 3);
  send({ c: { "light.desk": { "+": { a: { supported_features: 0 } } } } });
  t.mock.timers.tick(150);
  assert.deepEqual(events.slice(-2), ["invalidate", "refresh"]);
  docs.delete(second);
  follow.sync();
  await Promise.resolve();
  assert.deepEqual(events.slice(-2), ["stop", "light.desk"]);
  follow.reset();
  follow.sync();
  assert.equal(events.at(-1), "stop");
  const count = events.length;
  send({ a: { "light.desk": { s: "unknown" } } });
  t.mock.timers.tick(150);
  assert.equal(events.length, count);
  follow.dispose();
});
