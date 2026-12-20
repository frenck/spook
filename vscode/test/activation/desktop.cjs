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
  if (process.env.SPOOK_TEST_HOME) {
    assert.equal(spook.packageJSON.main, "./session.cjs");
    await checkConnected(spook);
  } else {
    assert.equal(spook.packageJSON.main, "./dist/desktop.cjs");
    await require("./web/run.cjs").checkWorkspace("file", "desktop");
  }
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

async function checkConnected(spook) {
  const { commands, window, Uri } = vscode;
  const root = process.env.SPOOK_TEST_ROOT;
  const source = join(root, "server/home/automations.yaml");
  const saved = readFileSync(source);
  await spook.activate();
  const unchanged = () =>
    assert.ok(
      readFileSync(source).equals(saved),
      "Review changed the saved automation",
    );
  const address = (await stageAutomation(unchanged)).toString();
  assert.ok(
    readFileSync(source).equals(saved),
    "Staging changed the saved automation",
  );
  const uri = Uri.parse(address);
  assert.equal(uri.scheme, "spook");
  await commands.executeCommand("vscode.open", uri);
  const doc = window.activeTextEditor.document;
  assert.equal(doc.uri.toString(), uri.toString());
  assert.match(doc.getText(), /description: Desktop update/);
  await commands.executeCommand("spook.reconnect");
  assert.match(doc.getText(), /description: Desktop update/);
  assert.ok(
    readFileSync(source).equals(saved),
    "Reconnect changed the saved automation",
  );
  await commands.executeCommand("spook.saveDocument");
  assert.ok(!doc.isDirty);
  console.log("Recovered and published the desktop draft after reconnecting");
}

async function stageAutomation(unchanged) {
  const { commands, window } = vscode;
  let settled = false;
  const opening = Promise.resolve(
    commands.executeCommand("spook.openAutomation"),
  ).finally(() => {
    settled = true;
  });
  for (
    let i = 0;
    i < 60 && window.activeTextEditor?.document.uri.scheme !== "spook";
    i++
  ) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (settled || window.activeTextEditor?.document.uri.scheme === "spook")
      break;
    await commands.executeCommand(
      "workbench.action.acceptSelectedQuickOpenItem",
    );
  }
  const editor = window.activeTextEditor;
  assert.equal(editor?.document.uri.scheme, "spook");
  await opening;
  const doc = editor.document;
  assert.match(doc.uri.path, /\/automations\/browser_smoke\.yaml$/);
  await require("./desktop-review.cjs").checkReview(editor, unchanged);
  const active = await window.showTextDocument(doc);
  const start = doc.getText().indexOf("Original");
  assert.ok(start >= 0);
  assert.ok(
    await active.edit((edit) =>
      edit.replace(
        new vscode.Range(doc.positionAt(start), doc.positionAt(start + 8)),
        "Desktop update",
      ),
    ),
  );
  assert.ok(doc.isDirty);
  assert.ok(await doc.save());
  assert.ok(!doc.isDirty);
  await commands.executeCommand("workbench.action.closeActiveEditor");
  const open = () =>
    window.tabGroups.all.some((group) =>
      group.tabs.some(
        (tab) => tab.input?.uri?.toString() === doc.uri.toString(),
      ),
    );
  for (let i = 0; i < 50 && open(); i++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(!open());
  console.log("Staged the desktop draft locally and closed its tab");
  return doc.uri;
}
