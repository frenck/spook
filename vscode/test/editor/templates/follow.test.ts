import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { type Answer, limit } from "../../../src/editor/templates/answer.ts";
import { followTemplate, slow } from "../../../src/editor/templates/follow.ts";

const listeners = { all: false, entities: [], domains: [], time: true };

function follow(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"] });
  const answers: [Answer, boolean][] = [];
  let send!: (event: unknown) => void;
  let confirm!: () => void;
  let refuse!: (error: unknown) => void;
  let stopped = 0;
  let asked: unknown;
  const following = followTemplate(
    {
      subscribe(type, fields, listener) {
        asked = { type, ...fields };
        send = listener;
        return new Promise((resolve, reject) => {
          confirm = () => resolve(() => void stopped++);
          refuse = reject;
        });
      },
    },
    "{{ 1 }}",
    (answer, long) => answers.push([answer, long]),
  );
  return {
    answers,
    following,
    send: (event: unknown) => send(event),
    confirm: async () => {
      confirm();
      await following.settled;
    },
    refuse: async (error: unknown) => {
      refuse(error);
      await following.settled;
    },
    later: (time: number) => t.mock.timers.tick(time),
    asked: () => asked,
    stopped: () => stopped,
  };
}

test("a quick template goes on, and warnings are not an answer", async (t) => {
  const f = follow(t);
  assert.deepEqual(f.asked(), {
    type: "render_template",
    template: "{{ 1 }}",
    strict: true,
    report_errors: true,
    timeout: limit,
  });
  await f.confirm();
  f.send({ error: "private", level: "WARNING" });
  f.send({ result: 1, listeners });
  f.later(10 * slow);
  f.send({ error: "Wrong", level: "ERROR" });
  assert.deepEqual(f.answers, [
    [{ result: 1, listeners }, false],
    [{ error: "Wrong" }, false],
  ]);
  assert.equal(f.stopped(), 0);
  f.following.end();
  f.send({ result: 2 });
  assert.equal(f.stopped(), 1);
  assert.equal(f.answers.length, 2);
});

test("one that takes long stops after its first result", async (t) => {
  for (const confirmFirst of [true, false]) {
    const f = follow(t);
    if (confirmFirst) {
      f.later(slow);
      await f.confirm();
      f.send({ result: 1 });
    } else {
      f.later(slow);
      f.send({ result: 1 });
      await f.confirm();
    }
    f.send({ result: 2 });
    assert.deepEqual(f.answers, [[{ result: 1 }, true]]);
    assert.equal(f.stopped(), 1);
    t.mock.timers.reset();
  }
});

test("a mistake on the way does not make a slow one look quick", async (t) => {
  const f = follow(t);
  f.send({ error: "Wrong", level: "ERROR" });
  f.later(slow);
  await f.confirm();
  assert.equal(f.stopped(), 0);
  f.send({ result: 1 });
  assert.deepEqual(f.answers.at(-1), [{ result: 1 }, true]);
  assert.equal(f.stopped(), 1);
});

test("a refusal says whether it took long, and nothing after the end", async (t) => {
  const f = follow(t);
  f.later(limit * 1000);
  const error = { code: "template_error" };
  await f.refuse(error);
  assert.deepEqual(f.answers, [[{ refused: error }, true]]);
  t.mock.timers.reset();

  const ended = follow(t);
  ended.following.end();
  await ended.refuse(error);
  assert.deepEqual(ended.answers, []);
  t.mock.timers.reset();

  const late = follow(t);
  late.following.end();
  await late.confirm();
  assert.equal(late.stopped(), 1);
});
