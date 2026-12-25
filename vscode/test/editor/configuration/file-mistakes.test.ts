import assert from "node:assert/strict";
import test from "node:test";

import { fileMistakes } from "../../../src/editor/configuration/file-mistakes.ts";
import { fakeDocument } from "../../document.ts";

function titles(text: string, area?: string, domain?: string) {
  const doc = fakeDocument(text);
  const source = {
    path: "file.yaml",
    data: { area: () => area, domain: () => domain },
  } as unknown as Parameters<typeof fileMistakes>[1];
  return fileMistakes(doc, source).map(({ fix }) => fix?.title);
}

const rows = `- alias: Hall
  triggers: []
  actions:
    - delay: 5
     - delay: 6
`;

test("the place of a file says what its rows are", () => {
  const indented = rows.replaceAll(/^/gm, "  ").trimEnd();
  for (const [text, area] of [
    [rows, "automation"],
    ["automation:\n" + indented, "root"],
    ["automation hall:\n" + indented, "package"],
    ["hall:\n  sequence:\n    - delay: 5\n     - delay: 6\n", "script"],
    ["sequence:\n  - delay: 5\n   - delay: 6\n", "script:named"],
    ["- triggers: []\n   sensor: []\n", "template"],
  ])
    assert.deepEqual(titles(text, area), ["Take away 1 space"], area);
  // A blueprint is not included by another file. Its folder says what it is.
  assert.deepEqual(
    titles(
      "blueprint:\n  name: Hall\n  domain: automation\ntriggers: []\nactions:\n  - delay: 5\n   - delay: 6\n",
      undefined,
      "automation",
    ),
    ["Take away 1 space"],
  );
});

test("a file Spook knows nothing about only has the parser", () => {
  assert.deepEqual(titles(rows), [undefined]);
  assert.deepEqual(titles(rows, "sensor"), [undefined]);
});
