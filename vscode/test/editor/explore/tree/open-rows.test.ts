import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import {
  liveLimit,
  openRows,
} from "../../../../src/editor/explore/tree/open-rows.ts";

function follower(open: string[], refuse = () => false) {
  const asked: string[][] = [];
  const stopped: number[] = [];
  const remote = {
    home: "https://house.test/",
    address: "https://house.test/",
    client: {
      async subscribe(_: string, { entity_ids }: { entity_ids: string[] }) {
        const index = asked.push(entity_ids) - 1;
        if (refuse()) throw new Error("unknown_command");
        return () => stopped.push(index);
      },
    },
  } as unknown as Remote;
  let notices = 0;
  const rows = openRows(
    () => open,
    () => undefined,
    () => {},
    () => notices++,
  );
  rows.connect(remote, false);
  rows.show(true);
  return { rows, asked, stopped, notices: () => notices };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("opening everything follows the first rows only, and says so", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const open = Array.from({ length: liveLimit + 1 }, (_, i) => "light.l" + i);
  const { rows, asked, stopped } = follower(open);
  t.mock.timers.tick(250);
  await settle();
  assert.equal(asked[0].length, liveLimit);
  assert.equal(rows.limited(), true);

  open.pop();
  rows.moved();
  rows.moved();
  t.mock.timers.tick(250);
  assert.equal(rows.limited(), false);
  assert.equal(asked.length, 1, "the same rows need no new subscription");

  open.length = 0;
  rows.moved();
  t.mock.timers.tick(250);
  assert.deepEqual(stopped, [0]);
  assert.equal(asked.length, 1, "an empty list would mean the whole home");
});

test("a home that refuses to follow is asked again only on the next refresh", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let refuse = true;
  const { rows, asked } = follower(["light.hall"], () => refuse);
  t.mock.timers.tick(250);
  await settle();
  assert.equal(rows.failed(), true);
  t.mock.timers.tick(60_000);
  assert.equal(asked.length, 1);

  refuse = false;
  rows.moved();
  t.mock.timers.tick(250);
  await settle();
  assert.equal(asked.length, 2);
  assert.equal(rows.failed(), false);
});
