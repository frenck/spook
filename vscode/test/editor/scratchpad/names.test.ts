import assert from "node:assert/strict";
import test from "node:test";

import type { CompletionSource } from "../../../src/editor/completion/source.ts";
import { visibleVariables } from "../../../src/editor/variables/template-scope.ts";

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
