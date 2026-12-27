import assert from "node:assert/strict";
import test from "node:test";

import type { ConfigurationFile } from "../../../../src/editor/configuration/file-providers.ts";
import type { ConfigurationSource } from "../../../../src/editor/configuration/workspace.ts";
import { applyEdits } from "../../../../src/editor/yaml/spans.ts";
import { linedDocument } from "../../../document.ts";
import { fakeVscode } from "../../../fake-vscode.ts";
import { madeId } from "./made-id.ts";

const providers: any[] = [];
const { workspace } = fakeVscode({
  workspace: { isTrusted: true },
  languages: {
    registerCodeActionsProvider: (_, provider) => providers.push(provider),
  },
});
const { idOwners } =
  await import("../../../../src/editor/configuration/ids/owners.ts");
const { registerIdFixes } =
  await import("../../../../src/editor/configuration/ids/fixes.ts");
const { idProblems } =
  await import("../../../../src/editor/configuration/ids/problems.ts");

// What the lightbulb offers on a line: by itself, or when somebody asks.
const offered = (source: string, ...rest: [string, number, boolean?]) =>
  offeredIn(linedDocument(source, { uri: "file:///a.yaml" }), ...rest);

async function offeredIn(
  doc: ReturnType<typeof linedDocument>,
  area: string,
  line: number,
  isAsked = true,
) {
  workspace.isTrusted = true;
  const source = doc.getText();
  providers.length = 0;
  const configuration = {
    current: () => true,
    path: "a.yaml",
    data: { area: () => area },
  } as unknown as ConfigurationSource;
  registerIdFixes({
    doc,
    selector: "yaml",
    source: async () => configuration,
  } as unknown as ConfigurationFile);

  const problems = await idProblems(doc, configuration);
  const diagnostics = problems.filter(({ range }) => range.start.line === line);
  const range = doc.lineAt(line).range;
  const actions = await Promise.all(
    providers.map((provider) =>
      provider.provideCodeActions(
        doc,
        range,
        { diagnostics, triggerKind: isAsked ? 1 : 2 },
        { isCancellationRequested: false },
      ),
    ),
  );
  return actions.flat().flatMap((action) => {
    if (!action) return [];
    const edits = action.edit.edits.map(({ range, text }: any) => ({
      start: doc.offsetAt(range.start),
      end: doc.offsetAt(range.end),
      text,
    }));
    const result = applyEdits(source, edits);
    return [[action.title, result.replace(madeId, "NEW"), result] as const];
  });
}

const shown = (actions: Awaited<ReturnType<typeof offered>>) =>
  actions.map(([title, result]) => [title, result]);

test("an automation without an ID can get one, and so can all of them", async () => {
  assert.deepEqual(shown(await offered("- alias: Hall", "automation", 0)), [
    ["Add a unique ID", "- id: NEW\n  alias: Hall"],
  ]);

  const two = "- alias: Hall\n- id: a\n- alias: Porch\n";
  const actions = await offered(two, "automation", 2, false);
  assert.deepEqual(shown(actions), [
    ["Add a unique ID", "- alias: Hall\n- id: a\n- id: NEW\n  alias: Porch\n"],
    [
      "Add a unique ID to all 2 automations without one",
      "- id: NEW\n  alias: Hall\n- id: a\n- id: NEW\n  alias: Porch\n",
    ],
  ]);
  assert.equal(new Set(actions[1][2].match(madeId)).size, 2);
});

test("a long file is looked through once for all of them", async () => {
  const count = 50;
  const doc = linedDocument("- alias: Hall\n".repeat(count));
  const owners = idOwners(doc, "automation");
  let looks = 0;
  const each = owners[Symbol.iterator].bind(owners);
  const some = owners.some.bind(owners);
  const find = owners.find.bind(owners);
  Object.assign(owners, {
    [Symbol.iterator]: () => (looks++, each()),
    some: (...args: Parameters<typeof some>) => (looks++, some(...args)),
    find: (...args: Parameters<typeof find>) => (looks++, find(...args)),
  });

  const actions = await offeredIn(doc, "automation", 0, false);
  assert.match(actions[1][0], /all 50 automations/);
  // For the problems, and for the fixes.
  assert.equal(looks, 2);
});

test("only the copy can get another ID", async () => {
  const source =
    "- id: hall\n  triggers: []\n  actions: []\n- id: hall\n  triggers: []\n  actions: []\n";
  assert.deepEqual(await offered(source, "automation", 0), []);
  assert.deepEqual(shown(await offered(source, "automation", 3)), [
    [
      "Give this copy a new ID",
      "- id: hall\n  triggers: []\n  actions: []\n- id: NEW\n  triggers: []\n  actions: []\n",
    ],
  ]);
});

test("an entity without an ID is fine, so only offer one on request", async () => {
  const source = "- sensor:\n    - name: Hall";
  assert.deepEqual(await offered(source, "template", 1, false), []);
  assert.deepEqual(shown(await offered(source, "template", 1)), [
    ["Add a unique ID", "- sensor:\n    - unique_id: NEW\n      name: Hall"],
  ]);
});
