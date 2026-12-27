import assert from "node:assert/strict";
import test from "node:test";

import type { ConfigurationProjects } from "../../../../src/editor/configuration/workspace.ts";
import { applyEdits, type Edit } from "../../../../src/editor/yaml/spans.ts";
import { fakeDocument } from "../../../document.ts";
import { fakeVscode } from "../../../fake-vscode.ts";
import { Range } from "../../../vscode.ts";
import { madeId } from "./made-id.ts";

const messages: string[] = [];
const { commands, window } = fakeVscode({
  window: {
    showInformationMessage: (message: string) => void messages.push(message),
  },
});
const { registerIdCommand } =
  await import("../../../../src/editor/configuration/ids/command.ts");

// Runs the command with a cursor at every ⌖.
async function run(source: string, area: string, scheme = "file") {
  const parts = source.split("⌖");
  let text = parts.join("");
  let at = 0;
  const selections = parts.slice(0, -1).map((part) => {
    at += part.length;
    return new Range(at, at);
  });
  const document = fakeDocument(() => text, { uri: { scheme } });
  let undoSteps = 0;
  window.activeTextEditor = {
    document,
    selections,
    revealRange() {},
    async edit(change: (edit: object) => void) {
      const edits: Edit[] = [];
      change({
        insert: (start: number, text: string) =>
          edits.push({ start, end: start, text }),
      });
      text = applyEdits(text, edits);
      undoSteps++;
      return true;
    },
  };
  messages.length = 0;
  registerIdCommand({
    get: async () => ({ path: "a.yaml", data: { area: () => area } }),
  } as unknown as ConfigurationProjects);
  await commands["spook.generateId"]();
  return { text, undoSteps };
}

test("every cursor gets an ID of its own, in one step to undo", async () => {
  const { text, undoSteps } = await run(
    "- unique_id: ⌖\n- unique_id: ⌖\n- unique_id: ⌖".replaceAll(
      "- ",
      "- platform: rest\n  ",
    ),
    "sensor",
  );
  assert.equal(new Set(text.match(madeId)).size, 3);
  assert.equal(undoSteps, 1);
  assert.deepEqual(messages, []);
});

test("two cursors on one automation give it one ID", async () => {
  const { text } = await run("- ali⌖as: Hall\n  mo⌖de: single", "automation");
  assert.equal(text.match(madeId)?.length, 1);
  assert.match(text, /^- id: \S+\n {2}alias: Hall\n {2}mode: single$/);

  for (const source of [
    "- ali⌖as: Hall\n  ⌖",
    "- ali⌖as: Hall\n  ⌖\n  id: ⌖",
    "- ⌖\n  ali⌖as: Hall",
  ]) {
    const { text } = await run(source, "automation");
    assert.equal(text.match(madeId)?.length, 1, source);
  }
});

test("a cursor where no ID belongs does not stop the others", async () => {
  const { text } = await run(
    "- ali⌖as: Hall\n  actions:\n  ⌖\n  - delay: 1\n- al⌖ias: Porch\n  triggers:\n    - id: ⌖",
    "automation",
  );
  assert.equal(
    text.replace(madeId, "NEW"),
    "- id: NEW\n  alias: Hall\n  actions:\n  \n  - delay: 1\n- id: NEW\n  alias: Porch\n  triggers:\n    - id: ",
  );
});

test("say so when a new ID does not belong at any cursor", async () => {
  const trigger = "- triggers:\n    - id: ⌖";
  const { text, undoSteps } = await run(trigger, "automation");
  assert.equal(text, trigger.replace("⌖", ""));
  assert.equal(undoSteps, 0);
  assert.match(messages[0], /does not belong here/);
});

test("Home Assistant gives a draft its ID", async () => {
  const { undoSteps } = await run("id: ⌖\nalias: H⌖all", "automation", "spook");
  assert.equal(undoSteps, 0);
  const { text } = await run("webhook_id: ⌖", "", "spook");
  assert.equal(text.match(madeId)?.length, 1);
});
