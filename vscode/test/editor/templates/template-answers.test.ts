import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { TemplateAnswers } from "../../../src/editor/templates/template-answers.ts";
import { fakeDocument } from "../../document.ts";

setFlagsFromString("--expose-gc");
const collectGarbage: () => void = runInNewContext("gc");

const piece = (text: string) => ({
  kind: "script" as const,
  text: `- "{{ ${text} }}"`,
  start: 0,
});

test("answers about a text that is gone do not stay in memory", async () => {
  const answers = new TemplateAnswers();
  const doc = fakeDocument("");
  const client = { request: async <T>() => ({ findings: [] }) as T };
  const given: WeakRef<object>[] = [];

  async function type(text: string) {
    const [changed, same] = answers.questions(client, doc, [
      piece(text),
      piece("same"),
    ]);
    given.push(new WeakRef(await changed.ask()));
    await same.ask();
  }
  for (let edit = 0; edit < 20; edit++) await type("edit " + edit);

  // What a WeakRef gave out stays until the next turn.
  await setImmediate();
  collectGarbage();
  const kept = given.filter((answer) => answer.deref());
  assert.equal(kept.length, 1);
  assert.ok(answers);
});
