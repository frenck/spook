const assert = require("node:assert/strict");
const {
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} = require("node:fs");
const { join } = require("node:path");
const vscode = require("vscode");

exports.run = async () => {
  const root = process.env.SPOOK_TEST_ROOT;
  assert.equal(vscode.env.uiKind, vscode.UIKind.Desktop);
  const folders = vscode.workspace.workspaceFolders;
  assert.equal(folders?.length, 1);
  assert.equal(folders[0].uri.scheme, "file");
  const home = join(root, "home");
  assert.equal(realpathSync(folders[0].uri.fsPath), realpathSync(home));
  if (process.env.SPOOK_TEST_VERSION)
    assert.equal(vscode.version, process.env.SPOOK_TEST_VERSION);
  const files = () =>
    readdirSync(home, { recursive: true })
      .filter((name) => /\.ya?ml$/.test(name))
      .sort();
  const original = new Map(
    files().map((name) => [name, readFileSync(join(home, name))]),
  );
  assert.ok(original.has("configuration.yaml"));
  const spook = vscode.extensions.getExtension("frenck.spook");
  assert.ok(spook);
  assert.equal(
    realpathSync(spook.extensionPath),
    realpathSync(join(root, "extension")),
  );
  assert.equal(spook.packageJSON.main, "./dist/desktop.cjs");
  await require("./web/run.cjs").checkWorkspace("file", "desktop");
  assert.deepEqual(files(), [...original.keys()]);
  for (const [name, content] of original)
    assert.ok(
      readFileSync(join(home, name)).equals(content),
      "Test modified " + name,
    );
  console.log("Verified packaged Spook in desktop VS Code " + vscode.version);
  // Detect launchers that exit successfully without running the tests.
  writeFileSync(join(root, "passed"), "ok", { flag: "wx" });
};
