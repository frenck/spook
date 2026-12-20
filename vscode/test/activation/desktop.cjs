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
  writeFileSync(join(root, "passed"), vscode.version, { flag: "wx" });
};

async function checkConnected(spook) {
  const { commands, window, Uri } = vscode;
  const root = process.env.SPOOK_TEST_ROOT;
  const config = join(root, "server/home");
  const storage = join(config, ".storage");
  const dashboard = readdirSync(storage).find(
    (name) =>
      name.startsWith("lovelace.") &&
      readFileSync(join(storage, name), "utf8").includes(
        "custom:solar-arc-card",
      ),
  );
  assert.ok(dashboard, "Missing saved test dashboard");
  const sources = [
    join(config, "automations.yaml"),
    join(config, "scripts.yaml"),
    join(storage, dashboard),
  ];
  const saved = sources.map((path) => readFileSync(path));
  const unchanged = () =>
    sources.forEach((path, index) =>
      assert.ok(
        readFileSync(path).equals(saved[index]),
        "A local draft changed the stored " + kinds[index],
      ),
    );
  const { hasCopy } = await spook.activate();
  const drafts = [];
  for (const kind of kinds) {
    drafts.push(await stageDraft(kind, unchanged, hasCopy));
    unchanged();
  }
  await commands.executeCommand("spook.reconnect");
  unchanged();
  async function reopen({ address, text }) {
    const uri = Uri.parse(address);
    assert.equal(uri.scheme, "spook");
    await commands.executeCommand("vscode.open", uri);
    const doc = window.activeTextEditor.document;
    assert.equal(doc.uri.toString(), address);
    assert.equal(doc.getText(), text);
    return doc;
  }
  await recoverFromSidebar(drafts, unchanged);
  for (const draft of drafts) await reopen(draft);
  unchanged();
  for (const [index, draft] of drafts.entries()) {
    const doc = await reopen(draft);
    await commands.executeCommand("spook.saveDocument");
    assert.ok(!doc.isDirty);
    for (let i = index + 1; i < sources.length; i++)
      assert.ok(
        readFileSync(sources[i]).equals(saved[i]),
        "Publishing changed another draft",
      );
  }
  console.log(
    "Recovered and published all three desktop drafts after reconnecting",
  );
}

// Use the workbench commands behind End, Up and Enter. Opening by URI alone
// cannot catch a broken tree command or a stale row handle after reconnect.
async function recoverFromSidebar(drafts, unchanged) {
  const { commands, window } = vscode;
  const remaining = new Map(drafts.map(({ address, text }) => [address, text]));
  for (let index = 0; index < drafts.length; index++) {
    await commands.executeCommand("spook.showLocalChanges");
    await commands.executeCommand("spook.checkDraftRevisions");
    await new Promise((resolve) => setTimeout(resolve, 500));
    await commands.executeCommand("list.focusLast");
    for (let i = 0; i < index; i++)
      await commands.executeCommand("list.focusUp");
    await commands.executeCommand("list.select");
    for (let i = 0; i < 50 && !window.activeTextEditor; i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    const doc = window.activeTextEditor?.document;
    assert.ok(doc, "Local Drafts did not open row " + index);
    const address = doc.uri.toString();
    assert.ok(
      remaining.has(address),
      "Duplicate or unexpected draft at row " + index,
    );
    assert.equal(doc.getText(), remaining.get(address));
    remaining.delete(address);
    unchanged();
    await commands.executeCommand("workbench.action.closeActiveEditor");
  }
  assert.equal(remaining.size, 0);
  console.log(
    "Recovered all three unpublished drafts from the desktop sidebar by keyboard",
  );
}

const kinds = ["Automation", "Script", "Dashboard"];
const paths = {
  Automation: "/automations/browser_smoke.yaml",
  Script: "/scripts/script.browser_smoke.yaml",
  Dashboard: "/dashboards/dashboard.browser-test.yaml",
};

async function stageDraft(kind, unchanged, hasCopy) {
  const { commands, window } = vscode;
  let settled = false;
  const opening = Promise.resolve(
    commands.executeCommand("spook.open" + kind),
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
  assert.ok(
    editor.document.uri.path.endsWith(paths[kind]),
    "Unexpected document: " + editor.document.uri.path,
  );
  await require("./desktop-review.cjs").checkReview(kind, editor, unchanged);
  const doc = await require("./desktop-format.cjs").checkFormat(
    editor.document,
    unchanged,
    (text) => hasCopy(kind, text),
  );
  const active = await window.showTextDocument(doc);
  const start = doc.getText().indexOf("Original");
  assert.ok(start >= 0);
  assert.ok(
    await active.edit((edit) =>
      edit.replace(
        new vscode.Range(doc.positionAt(start), doc.positionAt(start + 8)),
        "Desktop " + kind,
      ),
    ),
  );
  assert.ok(doc.isDirty);
  const text = doc.getText();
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
  console.log("Staged and closed the desktop " + kind);
  return { address: doc.uri.toString(), text };
}
