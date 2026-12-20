const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const {
  commands,
  DiagnosticSeverity,
  languages,
  Range,
  window,
} = require("vscode");

async function until(message, probe) {
  for (let i = 0; i < 100; i++) {
    if (probe()) return;
    await delay(50);
  }
  throw new Error(message);
}

exports.checkFormat = async (doc, unchanged) => {
  const editor = await window.showTextDocument(doc);
  assert.equal(doc.uri.scheme, "spook");
  assert.ok(!doc.isDirty);
  const original = doc.getText();
  const match = /(?:description|title): Original$/m.exec(original);
  assert.ok(match, "Missing original fixture value");
  const offset = match.index + match[0].indexOf("Original");
  const start = doc.positionAt(offset);
  const restored = () => doc.getText() === original && !doc.isDirty;

  assert.ok(await editor.edit((edit) => edit.insert(start, "  ")));
  const spaced = doc.getText();
  assert.ok(doc.isDirty && spaced !== original);
  await commands.executeCommand("editor.action.formatDocument");
  await until(
    "Managed YAML formatting failed",
    () => doc.getText() === original,
  );
  unchanged();
  await commands.executeCommand("undo");
  await until(
    "Undo did not restore the spacing",
    () => doc.getText() === spaced,
  );
  await commands.executeCommand("undo");
  await until("Formatting probe left local changes", restored);

  const range = new Range(start, doc.positionAt(offset + "Original".length));
  const error = () =>
    languages
      .getDiagnostics(doc.uri)
      .find(
        (issue) =>
          issue.source === "Spook" &&
          issue.code === "yaml.syntax" &&
          issue.severity === DiagnosticSeverity.Error &&
          issue.range.start.isEqual(start),
      );
  assert.ok(
    await editor.edit((edit) => edit.replace(range, "] # PRIVATE_SENTINEL")),
  );
  await until("Missing managed YAML syntax diagnostic", error);
  assert.doesNotMatch(error().message, /PRIVATE_SENTINEL/);
  const invalid = doc.getText();
  await commands.executeCommand("spook.saveDocument");
  assert.ok(!doc.isDirty && doc.getText() === invalid && error());
  unchanged();
  await commands.executeCommand("undo");
  await until(
    "Undo left a stale YAML diagnostic or invalid text",
    () => doc.getText() === original && !error(),
  );
  assert.ok(await doc.save());
  assert.ok(restored());
  unchanged();
  console.log(
    "Verified managed YAML formatting, refused invalid save and undo without publishing",
  );
};
