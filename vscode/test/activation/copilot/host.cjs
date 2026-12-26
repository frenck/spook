const assert = require("node:assert/strict");
const { existsSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const vscode = require("vscode");

// Exercise the real evaluation bridge without a CLI, external socket or model.
// The server accepts an in-memory duplex exactly as it would a local client.
async function checkMixedBridge(tools, invoke) {
  const { Duplex, PassThrough } = require("node:stream");
  const { createInterface } = require("node:readline");
  const { mixedCatalog, mixedTrials, scoreRoute, bridge } =
    require("./live.cjs").mixed;
  const catalog = mixedCatalog(tools, invoke);
  const calls = [],
    failures = [];
  const server = bridge(catalog.tools, catalog.invoke, calls, failures);
  const input = new PassThrough();
  const output = new PassThrough();
  const socket = Duplex.from({ readable: input, writable: output });
  const replies = createInterface({ input: output });
  const lines = replies[Symbol.asyncIterator]();
  let id = 0;
  async function send(method, params = {}) {
    input.write(
      JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n",
    );
    const { value } = await lines.next();
    const response = JSON.parse(value);
    assert.equal(response.id, id);
    return response;
  }
  server.emit("connection", socket);
  try {
    const { result } = await send("tools/list");
    const names = result.tools.map((t) => t.name);
    assert.ok(names.includes("spookHealth") && names.includes("spook__health"));
    assert.ok(!names.includes("spookStageProposal"));
    for (const trial of mixedTrials) {
      calls.length = 0;
      const response = await send("tools/call", {
        name: trial.required[0],
        arguments: {},
      });
      const report = JSON.parse(response.result.content[0].text);
      if (trial.id === "local-health")
        assert.equal(report.review.scriptsWithMultipleCallers, 1);
      else assert.equal(report.integrations.items[0].domain, "fixture_weather");
      for (const candidate of mixedTrials)
        assert.equal(scoreRoute(candidate, calls), candidate === trial);
    }
    const denied = await send("tools/call", {
      name: "spook__save_config",
      arguments: {},
    });
    assert.equal(denied.error.code, -32601);
    assert.deepEqual(failures, []);
  } finally {
    input.end();
    replies.close();
    socket.end();
  }
}

exports.run = async () => {
  const root = process.env.SPOOK_TEST_ROOT;
  const spook = vscode.extensions.getExtension("frenck.spook");
  assert.equal(spook.extensionPath, join(root, "extension"));
  await spook.activate();
  const open = async (path) =>
    vscode.window.showTextDocument(
      await vscode.workspace.openTextDocument(join(root, "project", path)),
    );
  const editor = await open("automations/window.yaml");
  editor.selection = new vscode.Selection(8, 18, 8, 18);
  const names = () => vscode.lm.tools.map((tool) => tool.name);
  for (let i = 0; i < 100 && !names().includes("spook_project"); i++)
    await delay(100);
  const allowed = [
    "spook_project_context",
    "spook_project",
    "spook_selection",
    "spook_resolve_reference",
    "spook_validate_document",
    "spook_validate_proposal",
    "spook_health",
    "spook_scenario",
    "spook_impact",
  ];
  const tools = spook.packageJSON.contributes.languageModelTools.filter((t) =>
    allowed.includes(t.name),
  );
  assert.equal(tools.length, allowed.length);
  for (const { name } of tools) assert.ok(names().includes(name), name);
  async function invoke(name, input = {}) {
    const result = await vscode.lm.invokeTool(name, {
      input,
      toolInvocationToken: undefined,
    });
    const text = result.content[0].value;
    assert.doesNotMatch(
      text,
      /synthetic_canary|test_window|script\.announce|window\.yaml|Window reminder/,
    );
    return JSON.parse(text);
  }
  assert.equal(vscode.workspace.workspaceFolders.length, 1);
  assert.equal(
    vscode.workspace.workspaceFolders[0].uri.fsPath,
    join(root, "project"),
  );
  const original = editor.document.getText();
  const context = await invoke("spook_project_context");
  assert.equal(context.source, "project file");
  assert.equal(context.kind, "automation");
  assert.ok(context.contextId);
  assert.equal(context.ownerConnected, false);
  assert.equal(context.cursorContext.cursorLine, 9);
  assert.equal(context.references.otherFiles, 1);
  assert.deepEqual(context.ownership.via, ["!include_dir_merge_list"]);
  assert.ok(context.localChecks);
  assert.ok(names().includes("spook_stage_proposal"));
  const project = await invoke("spook_project");
  assert.equal(project.activeFile.shape, "list");
  assert.deepEqual(project.activeFile.via, ["!include_dir_merge_list"]);
  assert.equal(project.scriptReuse.scriptsWithMultipleCallers, 1);
  const impact = await invoke("spook_impact");
  assert.equal(impact.callers.direct, 2);
  assert.equal(impact.callers.otherFiles, 1);
  const health = await invoke("spook_health");
  assert.equal(health.review.scriptsWithMultipleCallers, 1);
  const scenario = await invoke("spook_scenario", {
    event: "restart",
    elapsedSeconds: 300,
  });
  assert.equal(scenario.phase, "trigger hold");
  const revised = await invoke("spook_validate_proposal", {
    yaml: original.replace("00:10:00", "00:15:00"),
  });
  assert.equal(revised.behavior.status, "ok");
  assert.ok(revised.behavior.changes.length);
  const references = await invoke("spook_resolve_reference");
  assert.equal(references.otherFiles, 1);
  assert.equal(references.scriptDefinitions, 1);
  assert.equal((await invoke("spook_selection")).version, context.version);
  const proposal = await invoke("spook_validate_proposal", {
    yaml: "alias: Reminder\nactions: []",
  });
  assert.ok(proposal.findings.some((f) => f.code === "proposal.rootShape"));
  assert.equal(
    (await invoke("spook_validate_document")).version,
    context.version,
  );
  if (process.env.SPOOK_LIVE_NODE)
    await require("./live.cjs").evaluate(root, tools, invoke);
  else {
    assert.equal(
      (await invoke("spook_stage_proposal", { yaml: "bad: [" })).status,
      "invalid",
    );
    await checkMixedBridge(tools, invoke);
    const staged = await invoke("spook_stage_proposal", {
      contextId: context.contextId,
      yaml: original.replace("00:10:00", "00:15:00"),
    });
    assert.equal(staged.status, "staged");
    assert.equal(staged.expiresInSeconds, 600);
    await vscode.commands.executeCommand("spook.automationSimulation");
    const findSimulation = () =>
      vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .find((tab) =>
          tab.input?.viewType?.endsWith("spook.automationSimulation"),
        );
    for (let i = 0; i < 50 && !findSimulation(); i++) await delay(100);
    const simulation = findSimulation();
    assert.ok(simulation);
    await vscode.window.tabGroups.close(simulation);
    await vscode.window.showTextDocument(editor.document);
  }
  assert.equal(editor.document.getText(), original);
  assert.equal(editor.document.isDirty, false);
  await editor.edit((edit) =>
    edit.insert(new vscode.Position(0, 0), "invalid: [\n"),
  );
  const dirty = await invoke("spook_project_context");
  assert.equal(dirty.unsavedBuffer, true);
  assert.ok(dirty.version > context.version);
  assert.equal(
    (
      await invoke("spook_validate_proposal", {
        yaml: original,
        contextId: context.contextId,
      })
    ).status,
    "unavailable",
  );
  const validation = await invoke("spook_validate_document");
  assert.equal(validation.version, dirty.version);
  assert.ok(validation.findings.some((f) => f.severity === "error"));
  await vscode.commands.executeCommand("workbench.action.files.revert");
  await open("secrets.yaml");
  for (const { name } of tools)
    assert.equal((await invoke(name)).status, "unavailable", name);
  const probe = vscode.extensions.getExtension("local.spook-routing");
  if (existsSync(join(root, "probe"))) {
    assert.ok(probe, "VS Code did not load the native chat observer");
    await (await probe.activate()).check(open);
  }
  writeFileSync(
    join(root, "passed"),
    "Verified Copilot editor tools in VS Code " +
      vscode.version +
      (probe ? " and native chat discovery" : ""),
    { flag: "wx" },
  );
};
