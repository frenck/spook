import assert from "node:assert/strict";
import test from "node:test";

import { fakeDocument } from "../../document.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { parsedYaml } from "../../parsed-yaml.ts";

fakeVscode({ workspace: {} });
const parsed = parsedYaml();
const { pages } = await import("../../../src/editor/used-by/pages.ts");

const script = (field: string) => `fields:\n  ${field}: {}\nsequence: []\n`;

test("typing in a draft reads what was there before only once", async () => {
  let text = script("room");
  const draft = { kind: "script", key: "hall", home: "home", original: text };
  const page = pages({ lookup: () => draft, home: () => "away" } as any);
  const doc = fakeDocument(() => text, { uri: { scheme: "spook" } });
  const look = async () => {
    parsed.length = 0;
    const found = await page.get(doc);
    assert.ok(found && found !== "later");
    return found;
  };

  const contracts = ({ subjects, before }: Awaited<ReturnType<typeof look>>) =>
    [before, subjects].map((found) => found?.map(({ contract }) => contract));
  const [room] = contracts(await look());
  assert.deepEqual(parsed, [text, text]);

  text = script("area");
  const [before, area] = contracts(await look());
  assert.deepEqual(parsed, [text]);
  assert.deepEqual(before, room);
  assert.notDeepEqual(area, room);

  // Saving makes another text the one from before.
  draft.original = text;
  assert.deepEqual(contracts(await look()), [area, area]);
});
