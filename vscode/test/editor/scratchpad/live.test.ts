import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  liveResult,
  type LiveResult,
} from "../../../src/editor/scratchpad/live.ts";
import { rest } from "../../../src/editor/templates/follow.ts";

type Listener = (event: unknown) => void;

// A home that answers when the test says so, and counts what is open.
function home(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const asked: {
    template: string;
    variables: unknown;
    timeout: unknown;
    emit: Listener;
    accept(): Promise<void>;
    refuse(code: string): Promise<void>;
  }[] = [];
  let open = 0;
  let most = 0;
  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  const client = {
    subscribe(
      type: string,
      fields: Record<string, unknown>,
      listener: Listener,
    ) {
      assert.equal(type, "render_template");
      assert.equal(fields.strict, true);
      open++;
      most = Math.max(most, open);
      return new Promise<() => void>((resolve, reject) => {
        asked.push({
          template: String(fields.template),
          variables: fields.variables,
          timeout: fields.timeout,
          emit: listener,
          accept: () => {
            resolve(() => {
              open--;
            });
            return settle();
          },
          refuse: (code) => {
            open--;
            reject(Object.assign(new Error("Refused: " + code), { code }));
            return settle();
          },
        });
      });
    },
  };
  return {
    client,
    asked,
    settle,
    get open() {
      return open;
    },
    get most() {
      return most;
    },
    async pass(time: number) {
      t.mock.timers.tick(time);
      await settle();
    },
  };
}

// The compiler thinks that what it saw before an await is still so.
const goodOf = (live: LiveResult) => live.good;
const mistakeOf = (live: LiveResult) => live.mistake;
const text = (value: string, variables = {}) => ({ text: value, variables });

test("it asks after a pause, and follows the home", async (t) => {
  const at = home(t);
  let told = 0;
  const live = liveResult(() => told++);
  live.connect(at.client);
  live.watch(true);
  live.ask(text("{{ 1 }}"));
  await at.pass(300);
  live.ask(text("{{ 12 }}", { trigger: 1 }));
  await at.pass(499);
  assert.equal(at.asked.length, 0);
  await at.pass(1);
  assert.equal(at.asked.length, 1);
  const [one] = at.asked;
  assert.equal(one.template, "{{ 12 }}");
  assert.deepEqual(one.variables, { trigger: 1 });
  assert.equal(one.timeout, 2);
  assert.equal(live.asking, true);

  // The answer can come before the confirmation.
  const listeners = { all: false, entities: ["a.b"], domains: [], time: true };
  one.emit({ result: 12, listeners });
  await one.accept();
  assert.equal(goodOf(live)?.result, 12);
  assert.deepEqual(goodOf(live)?.listeners, listeners);
  assert.equal(live.answered, true);
  assert.equal(live.live, true);

  const before = told;
  one.emit({ result: 13, listeners });
  assert.equal(goodOf(live)?.result, 13);
  assert.equal(told, before + 1);
  live.dispose();
  assert.equal(at.open, 0);
});

test("the answer of older text is never the answer of this text", async (t) => {
  const at = home(t);
  const live = liveResult(() => {});
  live.connect(at.client);
  live.watch(true);
  live.ask(text("old"), true);
  await at.pass(0);
  live.ask(text("new"));
  await at.pass(1000);
  // The first one is still busy, so the next one waits.
  assert.equal(at.asked.length, 1);
  at.asked[0].emit({ result: "old answer" });
  assert.equal(goodOf(live), undefined);
  await at.asked[0].accept();
  assert.equal(at.asked.length, 2);
  assert.equal(at.most, 1);

  at.asked[0].emit({ result: "old answer" });
  assert.equal(goodOf(live), undefined);
  at.asked[1].emit({ result: "new answer" });
  await at.asked[1].accept();
  assert.equal(goodOf(live)?.result, "new answer");

  live.ask(text("newer"));
  assert.equal(at.open, 0);
  assert.equal(goodOf(live)?.result, "new answer");
  assert.equal(live.answered, false);
});

test("a mistake keeps the last good result", async (t) => {
  const at = home(t);
  const live = liveResult(() => {});
  live.connect(at.client);
  live.watch(true);
  live.ask(text("good"), true);
  await at.pass(0);
  at.asked[0].emit({ result: "fine" });
  await at.asked[0].accept();
  live.ask(text("bad"));
  await at.pass(500);
  at.asked[1].emit({ error: "unused", level: "WARNING" });
  assert.equal(mistakeOf(live), undefined);
  at.asked[1].emit({
    error: "UndefinedError: 'trigger' is undefined",
    level: "ERROR",
  });
  await at.asked[1].accept();
  assert.equal(mistakeOf(live)?.missing, "trigger");
  assert.equal(goodOf(live)?.result, "fine");
  assert.equal(goodOf(live)?.question.text, "good");
  assert.equal(live.answered, true);

  // What was missing can come back without a word being typed.
  at.asked[1].emit({ result: "back" });
  assert.equal(mistakeOf(live), undefined);
  assert.equal(goodOf(live)?.result, "back");
});

test("a template that never ends says so, and is not asked again", async (t) => {
  const at = home(t);
  const live = liveResult(() => {});
  live.connect(at.client);
  live.watch(true);
  live.ask(text("{% for i in range(9**9) %}{% endfor %}"), true);
  await at.pass(0);
  await at.pass(2010);
  await at.asked[0].refuse("error");
  assert.match(mistakeOf(live)?.message ?? "", /not done after 2 seconds/);
  assert.equal(live.asking, false);
  await at.pass(rest * 2);
  assert.equal(at.asked.length, 1);
  live.now();
  await at.pass(0);
  assert.equal(at.asked.length, 2);
});

test("a slow template runs once a minute", async (t) => {
  const at = home(t);
  const live = liveResult(() => {});
  live.connect(at.client);
  live.watch(true);
  live.ask(text("slow"), true);
  await at.pass(0);
  await at.pass(1500);
  at.asked[0].emit({ result: 1 });
  await at.asked[0].accept();
  assert.equal(live.slow, true);
  assert.equal(at.open, 0);
  await at.pass(rest);
  assert.equal(at.asked.length, 2);
  assert.equal(live.asking, false);
  at.asked[1].emit({ result: 2 });
  await at.asked[1].accept();
  assert.equal(live.slow, false);
  assert.equal(at.open, 1);
});

test("nobody can see it, so nothing is asked", async (t) => {
  const at = home(t);
  const live = liveResult(() => {});
  live.connect(at.client);
  live.ask(text("one"), true);
  await at.pass(1000);
  assert.equal(at.asked.length, 0);
  live.watch(true);
  await at.settle();
  await at.asked[0].accept();
  assert.equal(at.open, 1);
  live.watch(false);
  assert.equal(at.open, 0);
  live.watch(true);
  await at.settle();
  assert.equal(at.asked.length, 2);
});

test("a lost connection is not a mistake, and it goes on after", async (t) => {
  const at = home(t);
  const live = liveResult(() => {});
  live.connect(at.client);
  live.watch(true);
  live.ask(text("one"), true);
  await at.pass(0);
  at.asked[0].emit({ result: 1 });
  await at.asked[0].accept();
  live.ask(text("two"));
  await at.pass(500);
  await at.asked[1].refuse("disconnected");
  live.connect(undefined);
  assert.equal(mistakeOf(live), undefined);
  assert.equal(goodOf(live)?.result, 1);

  live.ask(text("three"));
  await at.pass(5000);
  assert.equal(at.asked.length, 2);
  live.connect(at.client);
  await at.settle();
  assert.equal(at.asked[2].template, "three");
});

test("without live feedback it only runs when somebody says so", async (t) => {
  const at = home(t);
  const live = liveResult(() => {});
  live.keep(false);
  live.connect(at.client);
  live.watch(true);
  live.ask(text("one"), true);
  await at.pass(0);
  at.asked[0].emit({ result: 1 });
  await at.asked[0].accept();
  assert.equal(at.open, 0);

  live.ask(text("two"));
  await at.pass(rest * 2);
  live.watch(false);
  live.watch(true);
  await at.settle();
  assert.equal(at.asked.length, 1);
  live.now();
  await at.settle();
  assert.equal(at.asked[1].template, "two");
});

test("an empty text asks nothing", async (t) => {
  const at = home(t);
  const live = liveResult(() => {});
  live.connect(at.client);
  live.watch(true);
  live.ask(text(" \n"), true);
  await at.pass(1000);
  assert.equal(at.asked.length, 0);
});

test("no permission says what is needed", async (t) => {
  const at = home(t);
  const live = liveResult(() => {});
  live.connect(at.client);
  live.watch(true);
  live.ask(text("one"), true);
  await at.pass(0);
  await at.asked[0].refuse("unauthorized");
  assert.equal(mistakeOf(live)?.message, "Refused: unauthorized");
});

test("a mistake that the home solves later does not make a template slow", async (t) => {
  const at = home(t);
  const live = liveResult(() => {});
  live.connect(at.client);
  live.watch(true);
  live.ask(text("{{ 1 / states('sensor.a') | int }}"), true);
  await at.pass(0);
  await at.asked[0].accept();
  at.asked[0].emit({ error: "ZeroDivisionError", level: "ERROR" });
  await at.pass(30_000);
  at.asked[0].emit({ result: 1 });
  assert.equal(live.slow, false);
  assert.equal(live.live, true);
});

test("without live feedback a mistake ends it too", async (t) => {
  const at = home(t);
  const live = liveResult(() => {});
  live.keep(false);
  live.connect(at.client);
  live.watch(true);
  live.ask(text("{{ x }}"), true);
  await at.pass(0);
  at.asked[0].emit({
    error: "UndefinedError: 'x' is undefined",
    level: "ERROR",
  });
  await at.asked[0].accept();
  assert.equal(mistakeOf(live)?.missing, "x");
  assert.equal(at.open, 0);
});

test("after something unexpected the next one still runs", async (t) => {
  const at = home(t);
  const live = liveResult(() => {});
  let broken = true;
  live.connect({
    subscribe: (...asked: Parameters<typeof at.client.subscribe>) => {
      if (!broken) return at.client.subscribe(...asked);
      broken = false;
      throw new Error("unexpected");
    },
  } as never);
  live.watch(true);
  live.ask(text("one"), true);
  await at.pass(0);
  assert.equal(live.asking, false);
  live.now();
  await at.settle();
  assert.equal(at.asked.length, 1);
});
