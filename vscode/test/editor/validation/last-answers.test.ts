import assert from "node:assert/strict";
import test from "node:test";

import { linkedData } from "../../../src/editor/configuration/linked-data.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";
import {
  configurationInputProblems,
  schemasFor,
} from "../../../src/editor/validation/input-problems.ts";
import { lastAnswers } from "../../../src/editor/validation/last-answers.ts";

function home() {
  const state = { fails: false, maximum: 100 };
  const data = homeData(
    {
      async request<T>(type: string, fields?: Record<string, unknown>) {
        if (state.fails) throw new Error("Request timed out");
        if (type === "get_services") return { light: { turn_on: {} } } as T;
        if (type === "spook/editor/platform_schema" && !fields?.platform)
          return { platforms: ["numeric_state"] } as T;
        const above = { maximum: state.maximum };
        return { schema: { properties: { above } } } as T;
      },
    },
    ["action.schema", "platform.schema"],
  );
  return { state, data };
}

test("a check keeps the last answer until the home answers again", async () => {
  const { state, data } = home();
  const answers = lastAnswers(data);
  assert.equal(lastAnswers(data), answers);
  const limit = async () =>
    (await answers.schema("light.turn_on")).get("above")?.maximum;
  assert.equal(await limit(), 100);
  await answers.actions();

  state.fails = true;
  state.maximum = 50;
  data.invalidateActions();
  assert.equal(await limit(), 100);
  assert.ok((await answers.actions()).known?.has("light.turn_on"));

  // Everything else hears that the request failed.
  assert.equal((await data.schema("light.turn_on")).size, 0);
  await assert.rejects(data.actions(), /timed out/);

  state.fails = false;
  data.invalidateActions();
  assert.equal(await limit(), 50);
});

test("without an earlier answer a failed request still says nothing", async () => {
  const { state, data } = home();
  state.fails = true;
  const answers = lastAnswers(data);
  assert.equal((await answers.schema("light.turn_on")).size, 0);
  await assert.rejects(answers.actions(), /timed out/);
});

test("a linked file keeps its warnings when the list of triggers does not come", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1 });
  const { state, data } = home();
  const answers = lastAnswers(linkedData(data));
  const text =
    "triggers:\n  - trigger: numeric_state\n    above: 101\nactions: []";
  const problems = () =>
    configurationInputProblems(
      [{ kind: "automation", text, start: 0, end: text.length }],
      schemasFor(answers),
      () => false,
    );
  assert.equal((await problems()).length, 1);

  // What was asked before is too old by now, so the home is asked again.
  state.fails = true;
  t.mock.timers.tick(60_000);
  assert.equal((await problems()).length, 1);

  state.fails = false;
  state.maximum = 200;
  assert.equal((await problems()).length, 0);
});
