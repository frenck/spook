import assert from "node:assert/strict";
import test from "node:test";

import { documentationUrl } from "../../../../src/editor/home/documentation.ts";
import { templateHover } from "../../../../src/editor/templates/template-hover.ts";

function hover(expression: string, name: string, current = true) {
  const text = 'sequence:\n  - stop: "{{ ' + expression + ' }}"';
  return templateHover(
    { text, start: 0, kind: "script", current: () => current },
    text.indexOf(name) + 1,
  );
}

test("reference links distinguish functions, filters and tests with the same spelling", async () => {
  for (const [expression, word, slug] of [
    ["states('light.porch')", "states", "states"],
    ["x | float(0)", "float", "float"],
    ["x is not float", "float", "float_test"],
    ["x is equalto(0)", "equalto", "eq"],
    ["x | d(0)", "d", "default"],
  ]) {
    const result = await hover(expression, word);
    assert.ok(result?.card.description, word);
    assert.equal(
      documentationUrl(result.card.docs),
      "https://www.home-assistant.io/template-functions/" +
        slug +
        "/?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode",
    );
    assert.equal(result.end - result.start, word.length);
  }
});
test("method hover only applies to calls and honors cancellation", async () => {
  const result = await hover("states('light.x').split('.')", "split");
  assert.equal(result?.card.title, ".split()");
  assert.ok(documentationUrl(result?.card.docs));
  assert.equal(await hover("obj.split", "split"), undefined);
  assert.equal(await hover("'obj.split()'", "split"), undefined);
  assert.equal(await hover("states('light.x')", "states", false), undefined);
});
