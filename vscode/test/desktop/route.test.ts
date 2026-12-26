import assert from "node:assert/strict";
import test from "node:test";

import { answering, byItself } from "../../src/desktop/route.ts";
import { at } from "./street.ts";

const [first, second, third] = [
  "http://192.168.1.10:8123/",
  "http://homeassistant.local:8123/",
  "https://home.example/",
].map(at);
const quick = { headStart: 5, patience: 40 };

// How long an address takes to answer, or to say that nobody is there.
function look(times: Record<string, number>) {
  const looked: string[] = [];
  const stopped: string[] = [];
  return {
    looked,
    stopped,
    probe: (address: string, signal?: AbortSignal) => {
      looked.push(address);
      return new Promise<"upgraded">((resolve, reject) => {
        const time = times[address];
        let over = false;
        const timer = setTimeout(() => {
          over = true;
          if (time > 0) resolve("upgraded");
          else reject(Object.assign(new Error(), { code: "EHOSTUNREACH" }));
        }, Math.abs(time));
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          if (!over) stopped.push(address);
        });
      });
    },
  };
}

const forever = new AbortController().signal;

test("the first address wins when it answers, without trying the rest", async () => {
  const { probe, looked } = look({ [first]: 1, [second]: 1, [third]: 1 });
  assert.deepEqual(
    await answering([first, second, third], probe, forever, {
      headStart: 500,
      patience: 500,
    }),
    [first],
  );
  assert.deepEqual(looked, [first]);
});

test("a later one that answers sooner waits for the ones before it, but not for long", async () => {
  const near = look({ [first]: 25, [second]: 1 });
  assert.deepEqual(
    await answering([first, second], near.probe, forever, quick),
    [first, second],
  );

  const far = look({ [first]: 5000, [second]: 1 });
  assert.deepEqual(
    await answering([first, second], far.probe, forever, quick),
    [second],
  );
  assert.deepEqual(far.stopped, [first]);
});

test("nobody anywhere ends it with the reason, and somebody can stop it", async () => {
  const nobody = look({ [first]: -1, [second]: -1 });
  await assert.rejects(
    answering([first, second], nobody.probe, forever, quick),
    { code: "EHOSTUNREACH" },
  );

  const slow = look({ [first]: 5000, [second]: 5000 });
  const stop = new AbortController();
  const pending = answering([first, second], slow.probe, stop.signal, quick);
  setTimeout(() => stop.abort(new Error("enough")), 15);
  await assert.rejects(pending, /enough/);
  assert.deepEqual(slow.stopped.sort(), [first, second].sort());
});

test("only HTTPS, this computer, and what somebody allowed go by themselves", () => {
  const saved = {
    home: first,
    clientId: "client",
    refreshToken: "token",
    allowsHTTP: [second],
  };
  assert.equal(byItself(saved, first), false);
  assert.equal(byItself(saved, second), true);
  assert.equal(byItself(saved, third), true);
  assert.equal(byItself(saved, at("http://localhost:8123/")), true);
});
