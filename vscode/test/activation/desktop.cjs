const assert = require("node:assert/strict");
const {
  appendFileSync,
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
  const settings = vscode.workspace.getConfiguration("spook");
  for (const key of [
    "checks.askHome",
    "checks.namesAndFields",
    "sidebar.alwaysShow",
    "typing.newLines",
    "drafts.undoSave",
    "debug.enabled",
    "configurationFolder.hideSystemFiles",
  ]) {
    assert.equal(settings.get(key), true, key);
    assert.equal(settings.inspect(key)?.globalValue, undefined, key);
  }
  const folders = vscode.workspace.workspaceFolders;
  assert.equal(folders?.length, 1);
  if (folders[0].uri.scheme === "spook-config") {
    await checkConfiguration(root, folders[0].uri);
    return;
  }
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
  for (let i = 0; i < 50 && editor.document.languageId !== "spook-yaml"; i++)
    await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(editor.document.languageId, "spook-yaml");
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

async function checkRemoteTemplates(root, folder) {
  // Seed the disposable server before opening its configuration.
  // Only the automatic server check can produce this state suggestion.
  const path = join(root, "server/home/configuration.yaml");
  const script = `
script remote:
  check_state:
    sequence:
      - wait_template: "{{ is_state('automation.browser_smoke', 'On') }}"
      - wait_template: >-
          {% from 'lib/lighting.jinja' import dim %}
          {{ dim() > 0 }}
`;
  appendFileSync(path, script);
  const uri = vscode.Uri.joinPath(folder, "configuration.yaml");
  const { document: doc } = await vscode.window.showTextDocument(uri);
  assert.ok(doc.getText().includes(script));
  const finding = () =>
    vscode.languages
      .getDiagnostics(uri)
      .find(
        (d) => d.source === "Spook templates" && d.code === "template.state",
      );
  for (let i = 0; i < 100 && !finding(); i++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  const issue = finding();
  assert.ok(issue, "Remote YAML did not automatically check the template");
  assert.equal(doc.getText(issue.range), "On");
  const unrelated = join(root, "unrelated.jinja");
  writeFileSync(unrelated, "{{ 5 }}");
  const other = await vscode.workspace.openTextDocument(
    vscode.Uri.file(unrelated),
  );
  assert.notEqual(other.languageId, "spook-jinja");
  const macro = vscode.Uri.joinPath(
    folder,
    "custom_templates/lib/lighting.jinja",
  );
  const definitions = await vscode.commands.executeCommand(
    "vscode.executeDefinitionProvider",
    uri,
    doc.positionAt(doc.getText().indexOf("dim() > 0") + 1),
  );
  assert.ok(
    definitions.some(
      (entry) => (entry.uri ?? entry.targetUri).toString() === macro.toString(),
    ),
    "F12 did not find the shared macro",
  );
  const editor = await vscode.window.showTextDocument(macro);
  assert.equal(editor.document.languageId, "spook-jinja");
  assert.ok(
    await editor.edit((edit) =>
      edit.insert(new vscode.Position(0, 0), "{# test #}\n"),
    ),
  );
  assert.ok(await editor.document.save());
  assert.equal(
    readFileSync(
      join(root, "server/home/custom_templates/lib/lighting.jinja"),
      "utf8",
    ),
    editor.document.getText(),
  );
  console.log(
    "Followed remote Jinja definition, checked language and saved macro",
  );
  await checkMacroFile(editor);
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  console.log(
    "Automatically checked a template in YAML of the configuration folder",
  );
}

// A file with macros gets the help that templates in YAML have.
async function checkMacroFile(editor) {
  const { document: doc } = editor;
  const { executeCommand } = vscode.commands;
  const saved = doc.getText();
  const write = async (text) => {
    const all = new vscode.Range(0, 0, doc.lineCount, 0);
    assert.ok(await editor.edit((edit) => edit.replace(all, text)));
  };
  const at = (text, extra = 0) =>
    doc.positionAt(doc.getText().indexOf(text) + extra);

  await write(
    "{% macro dim() %}\n  {% if a %}\n    b\n  {% endif %}\n{% endmacro %}\n",
  );
  const highlights = await executeCommand(
    "vscode.executeDocumentHighlights",
    doc.uri,
    at("if a", 1),
  );
  assert.deepEqual(
    highlights.map(({ range }) => doc.getText(range)),
    ["if", "endif"],
  );
  const [closing] = await executeCommand(
    "vscode.executeDefinitionProvider",
    doc.uri,
    at("macro", 1),
  );
  assert.equal(doc.getText(closing.targetSelectionRange), "endmacro");
  const folds = await executeCommand(
    "vscode.executeFoldingRangeProvider",
    doc.uri,
  );
  assert.deepEqual(
    folds.map(({ start, end }) => [start, end]),
    [
      [0, 3],
      [1, 2],
    ],
  );

  editor.selection = new vscode.Selection(at("b\n"), at("b\n"));
  await executeCommand("editor.action.commentLine");
  assert.equal(doc.lineAt(2).text, "    {# b #}");

  // Type at the end, so VS Code adds the closing marks.
  await write("\n");
  editor.selection = new vscode.Selection(0, 0, 0, 0);
  for (const text of "{% macro dim()") await executeCommand("type", { text });
  assert.equal(doc.lineAt(0).text, "{% macro dim()%}");

  await write("\n");
  const { items } = await executeCommand(
    "vscode.executeCompletionItemProvider",
    doc.uri,
    new vscode.Position(0, 0),
  );
  assert.ok(items.some(({ label }) => label === "macro … endmacro"));
  await write(saved);
  assert.ok(await doc.save());
  console.log(
    "Matched, folded, commented and completed blocks in a macro file",
  );
}

async function checkConfiguration(root, folder) {
  const { workspace, Uri, extensions } = vscode;
  const disk = join(root, "server/home/packages/demo");
  await extensions.getExtension("frenck.spook").activate();
  await checkTerminal();
  await checkRemoteTemplates(root, folder);
  const packages = Uri.joinPath(folder, "packages");
  const demo = Uri.joinPath(packages, "demo");
  const file = Uri.joinPath(demo, "initial.yaml");
  const renamed = Uri.joinPath(demo, "renamed.yaml");
  const fs = workspace.fs;
  assert.deepEqual(await fs.readDirectory(packages), [
    ["demo", vscode.FileType.Directory],
  ]);
  assert.deepEqual(await fs.readDirectory(demo), []);
  await fs.writeFile(file, new Uint8Array());
  assert.deepEqual(await fs.readDirectory(demo), [
    ["initial.yaml", vscode.FileType.File],
  ]);
  const doc = await workspace.openTextDocument(file);
  const edit = new vscode.WorkspaceEdit();
  edit.insert(
    file,
    new vscode.Position(0, 0),
    "input_boolean:\n  test_remote:\n",
  );
  assert.ok(await workspace.applyEdit(edit));
  assert.ok(await doc.save());
  assert.equal(readFileSync(join(disk, "initial.yaml"), "utf8"), doc.getText());
  await fs.rename(file, renamed);
  assert.deepEqual(readdirSync(disk), ["renamed.yaml"]);
  assert.deepEqual(await fs.readDirectory(demo), [
    ["renamed.yaml", vscode.FileType.File],
  ]);
  await checkClosedFiles(root, folder);
  const child = Uri.joinPath(demo, "cinema");
  const moved = Uri.joinPath(child, "lights.yaml");
  await fs.createDirectory(child);
  assert.deepEqual(await fs.readDirectory(child), []);
  await fs.rename(renamed, moved);
  assert.deepEqual(await fs.readDirectory(child), [
    ["lights.yaml", vscode.FileType.File],
  ]);
  assert.equal(
    readFileSync(join(disk, "cinema/lights.yaml"), "utf8"),
    doc.getText(),
  );
  await fs.delete(moved, { useTrash: false });
  await fs.delete(child, { recursive: true, useTrash: false });
  assert.deepEqual(readdirSync(disk), []);
  assert.deepEqual(await fs.readDirectory(demo), []);
  console.log(
    "Created, edited, renamed and deleted real remote YAML in Explorer's file provider",
  );
  writeFileSync(join(root, "passed"), vscode.version, { flag: "wx" });
}

// The settings and the database of the home are out of sight, and closed, also
// for somebody who chose to see them.
async function checkClosedFiles(root, folder) {
  const { fs } = vscode.workspace;
  const system = [".HA_VERSION", ".storage", "home-assistant_v2.db"];
  const shown = async () => {
    const names = (await fs.readDirectory(folder)).map(([name]) => name);
    return system.filter((name) => names.includes(name));
  };
  assert.deepEqual(await shown(), []);
  await vscode.workspace
    .getConfiguration("spook.configurationFolder")
    .update("hideSystemFiles", false, vscode.ConfigurationTarget.Global);
  assert.deepEqual(await shown(), system);

  const auth = vscode.Uri.joinPath(folder, ".storage/auth");
  const before = readFileSync(join(root, "server/home/.storage/auth"), "utf8");
  await assert.rejects(async () => fs.readFile(auth));
  await assert.rejects(async () => fs.writeFile(auth, new Uint8Array()));
  await assert.rejects(async () =>
    fs.delete(vscode.Uri.joinPath(folder, ".storage"), {
      recursive: true,
      useTrash: false,
    }),
  );
  await assert.rejects(async () =>
    fs.readFile(vscode.Uri.joinPath(folder, "home-assistant_v2.db")),
  );
  const after = readFileSync(join(root, "server/home/.storage/auth"), "utf8");
  assert.equal(after, before);
  console.log("Kept the settings and the database of the home closed");
}

async function checkTerminal() {
  assert.equal(vscode.window.terminals.length, 0);
  await vscode.commands.executeCommand("spook.openHomeTerminal");
  const unavailable = () =>
    vscode.window.terminals.find(
      (t) => t.name === "Home Assistant · Terminal unavailable",
    );
  for (let i = 0; i < 50 && !unavailable(); i++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(
    unavailable(),
    vscode.window.terminals.map((t) => t.name).join(", "),
  );
  assert.equal(vscode.window.terminals.length, 1);
  unavailable().dispose();
  console.log("Opened the Home Assistant notice without a local shell");
}
