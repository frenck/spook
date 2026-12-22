const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const {
  commands,
  languages,
  workspace,
  Range,
  Selection,
  window,
} = require("vscode");

async function until(message, probe, attempts = 100) {
  for (let i = 0; i < attempts; i++) {
    const value = await probe();
    if (value) return value;
    await delay(50);
  }
  throw new Error(message);
}

const cases = {
  Automation: [
    "trigger: time_pattern",
    "trigger",
    "platform",
    "trigger_platform",
    "Review platform → trigger…",
  ],
  State: [
    "- condition: time",
    '"on"',
    "onn",
    "condition.state",
    'Review “onn” → “"on"”…',
    (word) => `- condition: state
    entity_id: automation.browser_smoke
    state: ${word} # keep this
  - condition: state
    entity_id: automation.browser_smoke
    state: "{{ requested_state }}"\n  `,
  ],
  Dashboard: [
    "name: Kitchen",
    "name",
    "namee",
    "dashboard.card.field",
    "Review “namee” → “name”…",
  ],
  Script: [
    "- stop:",
    "seconds",
    "second",
    "duration.unit",
    "Review “second” → “seconds”…",
    (word) => "- delay:\n      " + word + ": 4\n  ",
  ],
};

exports.checkReview = async (kind, editor, unchanged) => {
  await checkCase(kind, editor, unchanged);
  if (kind === "Automation")
    await checkCase(
      "State",
      await window.showTextDocument(editor.document),
      unchanged,
    );
};

async function checkCase(kind, editor, unchanged) {
  const doc = editor.document;
  const before = doc.getText();
  const [anchor, correct, typo, code, title, insert] = cases[kind];
  const start = before.indexOf(anchor);
  assert.ok(start >= 0, "Missing " + kind + " anchor");
  const range = new Range(
    doc.positionAt(start),
    doc.positionAt(start + (insert ? 0 : correct.length)),
  );
  const change = insert ?? ((word) => word);
  const changed = (word) =>
    before.slice(0, start) +
    change(word) +
    before.slice(doc.offsetAt(range.end));
  const corrected = changed(correct);
  const legacy = changed(typo);
  assert.ok(await editor.edit((edit) => edit.replace(range, change(typo))));
  assert.equal(doc.getText(), legacy);
  const warnings = () =>
    languages
      .getDiagnostics(doc.uri)
      .filter(
        (item) =>
          item.source === "Spook" && (item.code?.value ?? item.code) === code,
      );
  const warning = () => warnings()[0];
  const issue = await until("Missing warning for " + code, warning);
  assert.equal(doc.getText(issue.range), typo);
  if (kind === "State")
    assert.equal(
      warnings().length,
      1,
      "A dynamic state must not receive a typo warning",
    );
  for (const accept of [false, true]) {
    // Diagnostics can reach the extension host before the workbench has
    // synchronized the corresponding code actions. Retry only the lookup.
    await until("Missing " + title, async () => {
      const actions = await commands
        .executeCommand(
          "vscode.executeCodeActionProvider",
          doc.uri,
          issue.range,
          "quickfix",
          10,
        )
        .then(undefined, (error) => {
          if (error?.name !== "Canceled") throw error;
        });
      const review = actions?.find((item) => item.title === title);
      return review?.edit && !review.isPreferred;
    });
    const previous = new Set(workspace.textDocuments);
    const active = await window.showTextDocument(doc);
    active.selection = new Selection(issue.range.start, issue.range.start);
    let applying;
    // Quick Fix returns before VS Code populates the action list. Accepting an
    // empty list does nothing, so open it again until the preview shows up.
    async function openPreview() {
      await commands.executeCommand("editor.action.quickFix");
      await delay(500);
      await commands.executeCommand("selectNextCodeAction");
      applying = commands.executeCommand("acceptSelectedCodeAction");
      return until(
        "No native preview model",
        () => {
          assert.equal(doc.getText(), legacy, "Edit applied without review");
          return workspace.textDocuments.find(
            (item) =>
              !previous.has(item) &&
              item.uri.scheme === "vscode-bulkeditpreview-editor" &&
              item.uri.path === doc.uri.path,
          );
        },
        60,
      );
    }
    try {
      let preview;
      for (let attempt = 0; !preview; attempt++) {
        try {
          preview = await openPreview();
        } catch (error) {
          if (attempt === 4 || error.message !== "No native preview model")
            throw error;
          await commands.executeCommand("hideCodeActionWidget");
        }
      }
      assert.equal(preview.getText(), legacy);
      await commands.executeCommand("list.focusFirst");
      await commands.executeCommand("refactorPreview.toggleCheckedState");
      await until(
        "Missing proposed edit in preview",
        () => preview.getText() === corrected,
      );
      assert.equal(doc.getText(), legacy);
      unchanged();
      await commands.executeCommand(
        accept ? "refactorPreview.apply" : "refactorPreview.discard",
      );
      await applying;
      // VS Code 1.100 can retain the preview model after the action settles.
      // Check the user is back in the original document instead.
      await until(
        "Draft did not regain focus",
        () => window.activeTextEditor?.document === doc,
      );
      if (accept)
        await until("Apply failed", () => doc.getText() === corrected);
      assert.equal(doc.getText(), accept ? corrected : legacy);
      unchanged();
    } catch (error) {
      await commands.executeCommand("refactorPreview.discard");
      throw error;
    }
  }
  await until("Warning survived correction", () => !warning());
  await commands.executeCommand("undo");
  await until(
    "Undo did not restore typo",
    () => doc.getText() === legacy && warning(),
  );
  await commands.executeCommand("undo");
  await until(
    "Undo did not restore saved text",
    () => doc.getText() === before && !doc.isDirty,
  );
  unchanged();
  console.log(
    kind +
      ": verified native review, discard, apply and undo without publishing",
  );
}
