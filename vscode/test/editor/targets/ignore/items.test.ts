import assert from "node:assert/strict";
import test from "node:test";

import type { TextDocument } from "vscode";

import type { Draft } from "../../../../src/editor/drafts/draft.ts";
import { configurationIndex } from "../../../../src/editor/navigation/configuration-symbols.ts";
import {
  draftItem,
  fileItems,
} from "../../../../src/editor/targets/ignore/items.ts";

async function placed(
  text: string,
  {
    domain = "automation",
    dashboard = false,
    ...more
  }: { domain?: string; dashboard?: boolean; linked?: unknown } = {},
  data: object = {},
) {
  const path = domain + "s.yaml";
  const index = configurationIndex(text, domain, path, false);
  const current = () => true;
  const symbols = index.symbols.map((symbol) => ({
    ...symbol,
    path,
    from: index.lines.linePos(symbol.start),
    to: index.lines.linePos(symbol.end),
  }));
  const host = {
    linked: async () => ({ current, dashboard }),
    projects: {
      get: async () => ({
        current,
        path,
        data: { limited: false, symbols, ...data },
      }),
    },
    ...more,
  } as unknown as Parameters<typeof fileItems>[0];
  const at = await fileItems(host, {
    positionAt: (offset: number) => ({
      line: index.lines.linePos(offset).line - 1,
    }),
  } as TextDocument);
  return (word: string) => {
    const item = at?.(text.lastIndexOf(word));
    return item && [item.kind, item.key, item.name()];
  };
}

test("a draft is the item it was opened from, once the home has it", () => {
  const draft = (more: object = {}) =>
    draftItem({
      kind: "automation",
      key: "0001",
      ref: { kind: "automation", id: "automation.hall" },
      text: "alias: Hallway lighting\n",
      ...more,
    } as Draft);
  // The name follows the text, the key stays.
  const item = draft()!;
  assert.deepEqual(
    [item.kind, item.key, item.name()],
    ["automation", "0001", "Hallway lighting"],
  );
  assert.equal(draft({ isNew: true }), undefined);
  assert.equal(draft({ kind: "scene" }), undefined);
});

test("a line in a file belongs to the automation or script around it", async () => {
  const at = await placed(
    "- id: '1'\n  alias: Hall\n  x: light.a\n- id: '2'\n  alias: Attic\n  x: light.b\n",
  );
  assert.deepEqual(at("light.a"), ["automation", "1", "Hall"]);
  assert.deepEqual(at("light.b"), ["automation", "2", "Attic"]);

  const script = await placed(
    "wake:\n  alias: Wake up\n  sequence:\n    - action: light.a\n",
    { domain: "script" },
  );
  assert.deepEqual(script("light.a"), ["script", "wake", "Wake up"]);
});

test("nobody guesses which item of the home it is", async () => {
  const hall = "- id: '1'\n  alias: Hall\n  x: light.a\n";
  assert.equal((await placed(hall + hall))("light.a"), undefined);
  assert.equal(
    (await placed("- alias: Hall\n  x: light.a\n"))("light.a"),
    undefined,
  );
  // A folder that was not read whole can have the same ID somewhere else.
  assert.equal(
    (await placed(hall, {}, { limited: true }))("light.a"),
    undefined,
  );
  assert.equal(
    (await placed(hall, { linked: async () => undefined }))("light.a"),
    undefined,
  );
});

test("a dashboard file goes by its address, and a part of one is unsure", async () => {
  const text = "views:\n  - cards: [{entity: light.a}]\n";
  const board = { domain: "dashboard", dashboard: true };
  const named = await placed(text, board, { dashboardId: () => "wall-panel" });
  assert.deepEqual(named("light.a"), ["dashboard", "wall-panel", "wall-panel"]);
  const part = await placed(text, board, { dashboardId: () => undefined });
  assert.equal(part("light.a"), undefined);
});
