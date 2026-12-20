const assert = require("node:assert/strict");
const { realpathSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const vscode = require("vscode");

exports.run = async () => {
  const root = process.env.SPOOK_TEST_ROOT;
  assert.equal(vscode.env.uiKind, vscode.UIKind.Desktop);
  const spook = vscode.extensions.getExtension("frenck.spook");
  assert.ok(spook);
  assert.equal(
    realpathSync(spook.extensionPath),
    realpathSync(join(root, "extension")),
  );
  assert.equal(spook.packageJSON.main, "./dist/desktop.cjs");
  await require("./web/run.cjs").checkWorkspace("file", "desktop");
  // Detect launchers that exit successfully without running the tests.
  writeFileSync(join(root, "passed"), "ok", { flag: "wx" });
};
