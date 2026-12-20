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

async function until(message, probe) {
  for (let i = 0; i < 100; i++) {
    const value = await probe();
    if (value) return value;
    await delay(50);
  }
  throw new Error(message);
}

exports.checkReview = async (editor, unchanged) => {
  const doc = editor.document;
  const before = doc.getText();
  const start = before.indexOf("trigger: time_pattern");
  assert.ok(start >= 0, "Missing time trigger");
  const range = new Range(doc.positionAt(start), doc.positionAt(start + 7));
  assert.ok(await editor.edit((edit) => edit.replace(range, "platform")));
  const legacy = before.replace(
    "trigger: time_pattern",
    "platform: time_pattern",
  );
  assert.equal(doc.getText(), legacy);
  const warning = () =>
    languages
      .getDiagnostics(doc.uri)
      .find(
        (item) =>
          item.source === "Spook" && item.code?.value === "trigger_platform",
      );
  const issue = await until("Missing managed trigger warning", warning);
  assert.equal(doc.getText(issue.range), "platform");
  for (const accept of [false, true]) {
    const actions = await commands.executeCommand(
      "vscode.executeCodeActionProvider",
      doc.uri,
      issue.range,
      "quickfix",
      10,
    );
    const review = actions.find(
      (item) => item.title === "Review platform → trigger…",
    );
    assert.ok(review?.edit && !review.isPreferred);
    const previous = new Set(workspace.textDocuments);
    const active = await window.showTextDocument(doc);
    active.selection = new Selection(issue.range.start, issue.range.start);
    await commands.executeCommand("editor.action.quickFix");
    // Quick Fix returns before VS Code populates the action list.
    await delay(500);
    await commands.executeCommand("selectNextCodeAction");
    const applying = commands.executeCommand("acceptSelectedCodeAction");
    try {
      const preview = await until("No native preview model", () => {
        assert.equal(doc.getText(), legacy, "Edit applied without review");
        return workspace.textDocuments.find(
          (item) =>
            !previous.has(item) &&
            item.uri.scheme === "vscode-bulkeditpreview-editor" &&
            item.uri.path === doc.uri.path,
        );
      });
      assert.equal(preview.getText(), legacy);
      await commands.executeCommand("list.focusFirst");
      await commands.executeCommand("refactorPreview.toggleCheckedState");
      await until(
        "Missing proposed trigger in preview",
        () => preview.getText() === before,
      );
      assert.equal(doc.getText(), legacy);
      unchanged();
      await commands.executeCommand(
        accept ? "refactorPreview.apply" : "refactorPreview.discard",
      );
      await applying;
      await until("Preview not closed", () => preview.isClosed);
      if (accept) await until("Apply failed", () => doc.getText() === before);
      assert.equal(doc.getText(), accept ? before : legacy);
      unchanged();
    } catch (error) {
      await commands.executeCommand("refactorPreview.discard");
      throw error;
    }
  }
  await until("Warning survived correction", () => !warning());
  await commands.executeCommand("undo");
  await until(
    "Undo did not restore platform",
    () => doc.getText() === legacy && warning(),
  );
  await commands.executeCommand("undo");
  await until(
    "Undo did not restore saved text",
    () => doc.getText() === before && !doc.isDirty,
  );
  unchanged();
  console.log(
    "Verified native review, discard, apply and undo without publishing",
  );
};
