import assert from "node:assert/strict";
import test from "node:test";

import { lineEnd, lineStart } from "../../../src/editor/yaml/lines.ts";
import { column } from "../../../src/editor/yaml/spans.ts";

test("a line starts and ends where it does, also the first one when it is blank", () => {
  const text = "\none\r\ntwo";
  assert.deepEqual(
    [0, 1, 3, 6, 9].map((at) => lineStart(text, at)),
    [0, 1, 1, 6, 6],
  );
  assert.deepEqual(
    [0, 1, 6].map((at) => lineEnd(text, at)),
    [0, 4, 9],
  );
  // On its own at the very end it is no line break, so it stays in the line.
  assert.equal(lineEnd("one\r", 0), 4);
  assert.deepEqual(
    [0, 1, 3, 9].map((at) => column(text, at)),
    [0, 0, 2, 3],
  );
});
