import assert from "node:assert/strict";
import test from "node:test";

import {
  type Away,
  awayNotice,
  awayState,
  wasState,
} from "../../src/connection/away.ts";
import { saysGoodbye } from "../../src/connection/reasons.ts";
import { momentText } from "../../src/i18n.ts";

const home = "https://house.example/";

test("a time says its date once it is no longer today", () => {
  const evening = new Date(2026, 8, 14, 21, 4).getTime();
  const sameDay = new Date(2026, 8, 14, 23, 0).getTime();
  const nextDay = new Date(2026, 8, 15, 8, 0).getTime();
  assert.match(momentText(evening, sameDay), /9:04/);
  assert.doesNotMatch(momentText(evening, sameDay), /14/);
  assert.match(momentText(evening, nextDay), /14.*9:04/);
});

test("every state of a home that is away names what happens and from when the rows are", () => {
  const since = Date.now();
  const say = (state: Away["state"]) =>
    [awayState, awayNotice].map((text) =>
      text({ home, name: "My Home", since, state }),
    );
  assert.deepEqual(say("reconnecting"), [
    "Reconnecting to My Home",
    `Reconnecting. This is how it was at ${momentText(since)}.`,
  ]);
  for (const [state, words] of [
    ["starting", "My Home is starting"],
    ["unanswered", "My Home is not answering"],
    ["stopped", "My Home is not connected"],
  ] as const)
    assert.deepEqual(say(state), [
      words,
      `${words}. This is how it was at ${momentText(since)}.`,
    ]);
});

test("a state from before the drop says so in words", () => {
  assert.equal(wasState("on", false), "on");
  assert.equal(wasState("on", true), "Was on");
});

test("only a refused, changed or removed sign-in is a goodbye", () => {
  for (const reason of ["closed", "auth_invalid", "account_changed"])
    assert.ok(saysGoodbye(reason), reason);
  for (const reason of ["disconnected", "timeout", "unsupported", undefined])
    assert.ok(!saysGoodbye(reason), String(reason));
});
