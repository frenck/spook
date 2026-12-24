import assert from "node:assert/strict";
import test from "node:test";
import { visibleVariables } from "../../../src/editor/variables/template-scope.ts";
import type { CompletionSource } from "../../../src/editor/completion/source.ts";

test("the names of the sample values are the variables of a scratch", () => {
  const source = {
    text: "{{ trigger }}",
    samples: { trigger: { to_state: "on" }, room: "Kitchen" },
  } as unknown as CompletionSource;
  assert.deepEqual(visibleVariables(source, 3), [
    { name: "trigger", detail: "Sample value" },
    { name: "room", detail: "Sample value" },
  ]);
});
