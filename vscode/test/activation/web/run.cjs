const vscode = require("vscode");

function check(ok, message) {
  if (!ok) throw new Error(message);
}

async function eventually(reason, probe) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const value = await probe();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(reason);
}

// Legacy syntax diagnostics carry {value, target}, where target links to the
// release notes. Device triggers keep a plain code.
function codeOf(item) {
  return item.code?.value ?? item.code;
}

exports.run = () => checkWorkspace("vscode-test-web", "web");
exports.checkWorkspace = checkWorkspace;

async function checkWorkspace(scheme, host) {
  const { workspace, window, languages, commands, Uri } = vscode;
  const extension = vscode.extensions.getExtension("frenck.spook");
  check(extension, "Packaged Spook extension missing");
  await extension.activate();
  check(extension.isActive, "Packaged extension activation failed");
  // The host generates a keyboard focus command for each contributed view.
  // Check registrations without invoking actions that can change the home.
  const registered = new Set(await commands.getCommands(true));
  const contributions = extension.packageJSON.contributes;
  for (const { command } of contributions.commands) {
    if (command === "spook.revealInspection") continue; // Only during inspection.
    if (host === "web" && command === "spook.manageHomes") continue;
    check(registered.has(command), "Missing registered command " + command);
  }
  for (const { id } of Object.values(contributions.views).flat()) {
    check(registered.has(id + ".focus"), "Missing focus command for " + id);
  }
  for (const entry of contributions.themes) {
    const file = Uri.joinPath(extension.extensionUri, entry.path);
    const theme = JSON.parse(
      new TextDecoder().decode(await workspace.fs.readFile(file)),
    );
    check(
      theme.name === entry.label && theme.colors["editor.background"],
      "Missing theme " + entry.label,
    );
  }
  const folder = workspace.workspaceFolders?.[0]?.uri;
  check(
    workspace.isTrusted && folder?.scheme === scheme,
    "Expected the trusted test workspace",
  );
  async function open(name) {
    const doc = await workspace.openTextDocument(Uri.joinPath(folder, name));
    if (name !== "ordinary.yaml")
      await eventually(
        "Missing Home Assistant YAML mode for " + name,
        () => doc.languageId === "spook-yaml",
      );
    return doc;
  }
  const root = await open("configuration.yaml");
  await window.showTextDocument(root);
  const target = Uri.joinPath(folder, "automations.yaml");
  await eventually("Include definition missing", async () => {
    const locations = await commands.executeCommand(
      "vscode.executeDefinitionProvider",
      root.uri,
      root.positionAt(root.getText().indexOf("automations.yaml") + 1),
    );
    return locations?.some(
      (location) => location.uri?.toString() === target.toString(),
    );
  });
  for (const [source, expected, alpha] of [
    ["'#ABC8'", "'#0FAF'", 136 / 255],
    ["10,  20, 30, .35", "0,  255, 170, 1", 0.35],
  ]) {
    const swatch = await eventually(
      "Missing theme swatch for " + source,
      async () => {
        const colors = await commands.executeCommand(
          "vscode.executeDocumentColorProvider",
          root.uri,
        );
        return colors.find((item) => root.getText(item.range) === source);
      },
    );
    check(
      Math.abs(swatch.color.alpha - alpha) < 0.00001,
      "Wrong theme transparency",
    );
    const options = await commands.executeCommand(
      "vscode.executeColorPresentationProvider",
      new vscode.Color(0, 1, 170 / 255, 1),
      { uri: root.uri, range: swatch.range },
    );
    check(
      options.some(
        (item) =>
          item.textEdit?.newText === expected &&
          item.textEdit.range.isEqual(swatch.range),
      ),
      "Theme picker lost formatting for " + source,
    );
  }
  async function expectHelp(document, word) {
    const position = document.positionAt(document.getText().indexOf(word) + 1);
    await eventually("Missing documentation hover for " + word, async () => {
      const hovers = await commands.executeCommand(
        "vscode.executeHoverProvider",
        document.uri,
        position,
      );
      return hovers.some(
        (card) =>
          card.range &&
          document.getText(card.range) === word &&
          card.contents.some((content) =>
            content.value?.includes("command:spook.openDocumentation"),
          ),
      );
    });
  }
  for (const word of [
    "homeassistant",
    "name",
    "packages",
    "automation",
    "script",
    "!secret",
    "!include_dir_named",
  ])
    await expectHelp(root, word);
  const choices = await commands.executeCommand(
    "vscode.executeCompletionItemProvider",
    root.uri,
    root.positionAt(root.getText().indexOf("automations.yaml") + 2),
  );
  check(
    choices.items.some(
      (item) =>
        item.label === "packages/" &&
        item.command?.command === "editor.action.triggerSuggest",
    ),
    "Missing include folder navigation",
  );
  const yaml = vscode.extensions.getExtension("redhat.vscode-yaml");
  if (yaml) await yaml.activate();
  await checkIntegrationFix(root);
  const doc = await open("automations.yaml");
  await window.showTextDocument(doc);
  await eventually("Missing scoped Jinja function highlighting", () =>
    highlightedFunction(doc, "states"),
  );
  for (const word of ["states", "lower", "defined"])
    await expectHelp(doc, word);
  check(
    !languages
      .getDiagnostics(doc.uri)
      .some((item) =>
        ["roundtrip.comment", "roundtrip.note"].includes(item.code),
      ),
    "File-backed comment flagged as lost",
  );
  const before = doc.getText();
  await commands.executeCommand("spook.formatConfiguration");
  check(
    doc.getText().includes("alias: Test") &&
      doc.getText() !== before &&
      doc.isDirty,
    "Expected a local unsaved formatting edit",
  );
  await commands.executeCommand("undo");
  check(doc.getText() === before, "Undo did not restore the original YAML");
  const at = before.indexOf("to_state.state") + "to_state.".length;
  const memberPosition = doc.positionAt(at + 2);
  await eventually("Missing scoped trigger completion", async () => {
    const choices = await commands.executeCommand(
      "vscode.executeCompletionItemProvider",
      doc.uri,
      memberPosition,
    );
    return choices?.items.some(
      (item) =>
        item.label === "state" &&
        item.range &&
        doc.getText(item.range.replacing ?? item.range) === "state",
    );
  });
  const cards = await commands.executeCommand(
    "vscode.executeHoverProvider",
    doc.uri,
    memberPosition,
  );
  check(
    cards.some(
      (card) =>
        card.range &&
        doc.getText(card.range) === "state" &&
        card.contents.some((content) => content.value?.includes("trigger.to")),
    ),
    "Missing trigger state hover",
  );
  const active = await window.showTextDocument(doc);
  await active.edit((edit) =>
    edit.insert(
      doc.positionAt(before.indexOf("  # File comments")),
      "    - stop: |-\n        if\n",
    ),
  );
  const blocks = await commands.executeCommand(
    "vscode.executeCompletionItemProvider",
    doc.uri,
    doc.positionAt(doc.getText().indexOf("        if\n") + 10),
  );
  check(
    blocks.items.some(
      (item) =>
        item.filterText === "if" && item.insertText?.value?.includes("endif"),
    ),
    "Missing Jinja block snippet",
  );
  await commands.executeCommand("undo");
  check(doc.getText() === before, "Undo did not remove the snippet probe");
  await checkSmartSelection(doc);
  if (yaml) {
    // Switching back to YAML should leave the other extension in charge.
    await languages.setTextDocumentLanguage(doc, "yaml");
    const editor = await window.showTextDocument(doc);
    check(
      await editor.edit((edit) =>
        edit.insert(doc.positionAt(before.length), "  alias: Repeated\n"),
      ),
      "Could not insert duplicate key",
    );
    const duplicates = () =>
      languages
        .getDiagnostics(doc.uri)
        .filter((item) => item.message.includes("unique"));
    await eventually("Other validator did not report duplicate", () =>
      duplicates().some((item) => item.source === "YAML"),
    );
    await new Promise((resolve) => setTimeout(resolve, 700));
    check(
      duplicates().length === 1 && duplicates()[0].source === "YAML",
      "Double reporting the same key",
    );
    await commands.executeCommand("undo");
    await eventually("Old diagnostic remained", () => !duplicates().length);
    console.log("Red Hat YAML coexistence passed", yaml.packageJSON.version);
  }
  const local = await languages.setTextDocumentLanguage(doc, "spook-yaml");
  check(local.languageId === "spook-yaml", "Home Assistant YAML mode missing");
  const editor = await window.showTextDocument(local);
  const duplicate = "  alias: Repeated\n";
  check(
    await editor.edit((edit) =>
      edit.insert(local.positionAt(before.length), duplicate),
    ),
    "Failed to make an unsaved edit",
  );
  const hasDuplicate = () =>
    languages
      .getDiagnostics(local.uri)
      .some(
        (item) => item.source === "Spook" && item.message.includes("unique"),
      );
  await eventually("No duplicate key problem", hasDuplicate);
  await commands.executeCommand("undo");
  await eventually("Stale duplicate key problem", () => !hasDuplicate());
  await open("blueprints/template/homeassistant/inverted_binary_sensor.yaml");
  await checkAnchors(await open("scripts.yaml"));
  await checkPackage(await open("packages/hallway.yaml"), expectHelp);
  await checkTemplateEntity(await open("packages/door.yaml"));
  await checkCleanup(await open("packages/cleanup.yaml"));
  await checkTemplateCleanup(await open("porch.yaml"));
  const dashboard = await open("dashboard.yaml");
  await window.showTextDocument(dashboard);
  const position = dashboard.positionAt(dashboard.getText().indexOf("tile"));
  await eventually("Missing dashboard card refactor", async () => {
    const choices = await commands.executeCommand(
      "vscode.executeCodeActionProvider",
      dashboard.uri,
      new vscode.Range(position, position),
      "refactor.rewrite",
    );
    return choices?.some(
      (action) => action.command?.command === "spook.moveDashboardCardTo",
    );
  });
  await checkVisibility(dashboard);
  await checkKeyFix(
    dashboard,
    "dashboard.visibility.condition",
    "Change visibility condition from",
    "numeric_stat",
    "numeric_state",
  );
  await checkKeyFix(
    dashboard,
    "dashboard.card.field",
    "Change card field from",
    "hide_stat",
    "hide_state",
  );
  await checkCardTypes(dashboard);
  await checkLocalTheme(dashboard, await open("configuration.yaml"));
  const unrelated = await open("ordinary.yaml");
  await window.showTextDocument(unrelated);
  check(unrelated.languageId === "yaml", "Unrelated YAML changed language");
  check(
    !(await highlightedFunction(unrelated, "states")),
    "Jinja highlighting escaped the configuration",
  );
  const edits = await commands.executeCommand(
    "vscode.executeFormatDocumentProvider",
    unrelated.uri,
    { tabSize: 2, insertSpaces: true },
  );
  if (!yaml) check(!edits?.length, "Unexpected formatter on unrelated YAML");
  console.log(
    "Spook " + host + " host checks passed",
    vscode.version,
    extension.packageJSON.version,
  );
}

async function checkSmartSelection(doc) {
  const { commands, window } = vscode;
  const editor = await window.showTextDocument(doc);
  const before = doc.getText();
  const index = before.indexOf("light.desk");
  check(index >= 0, "Missing selection fixture");
  const original = doc.positionAt(index + "light.de".length);
  editor.selection = new vscode.Selection(original, original);
  const ranges = [editor.selection];
  for (let step = 0; step < 3; step++) {
    const previous = ranges.at(-1);
    await commands.executeCommand("editor.action.smartSelect.expand");
    await eventually(
      "Expand selection did not grow",
      () =>
        editor.selection.contains(previous) &&
        !editor.selection.isEqual(previous),
    );
    ranges.push(editor.selection);
  }
  check(
    doc.getText(editor.selection).includes("light.desk"),
    "Expansion missed the YAML value",
  );
  ranges.pop();
  for (const previous of ranges.reverse()) {
    await commands.executeCommand("editor.action.smartSelect.shrink");
    await eventually(
      "Shrink selection did not restore the previous range",
      () => editor.selection.isEqual(previous),
    );
  }
  check(
    doc.getText() === before,
    "Expand and shrink selection changed the YAML",
  );
}

async function checkTemplateCleanup(doc) {
  const { commands, workspace, window, languages } = vscode;
  await window.showTextDocument(doc);
  const text = doc.getText();
  const warnings = () =>
    languages
      .getDiagnostics(doc.uri)
      .filter(
        (item) =>
          item.source === "Spook" &&
          ["top_level_renamed", "trigger_platform", "service_renamed"].includes(
            codeOf(item),
          ),
      );
  await eventually(
    "Missing template include cleanup",
    () => warnings().length === 4,
  );
  const actions = await commands.executeCommand(
    "vscode.executeCodeActionProvider",
    doc.uri,
    warnings()[0].range,
    "quickfix",
  );
  const all = actions.find((a) =>
    a.title.startsWith("Update all 4 legacy syntax uses in this file"),
  );
  // Studio exercises interactive confirmation. Here check every proposed
  // replacement against the fixture, then apply those text edits together.
  check(all?.edit?.size === 1, "Missing template cleanup preview");
  const changes = all.edit.get(doc.uri);
  check(changes.length === 4, "Unexpected template cleanup count");
  const reviewed = new vscode.WorkspaceEdit();
  reviewed.set(doc.uri, changes);
  check(await workspace.applyEdit(reviewed), "Template cleanup did not apply");
  check(
    doc.getText() ===
      text
        .replace("trigger:", "triggers:")
        .replace("platform:", "trigger:")
        .replace("action:", "actions:")
        .replace("service:", "action:"),
    "Template cleanup changed unrelated YAML",
  );
  await eventually(
    "Template warnings remained after cleanup",
    () => !warnings().length,
  );
  await commands.executeCommand("undo");
  await eventually(
    "Template cleanup undo failed",
    () => doc.getText() === text && warnings().length === 4,
  );
}

async function checkCleanup(doc) {
  const { commands, languages, window, workspace, ConfigurationTarget } =
    vscode;
  await window.showTextDocument(doc);
  const before = doc.getText();
  const issue = (code) =>
    languages
      .getDiagnostics(doc.uri)
      .find((item) => item.source === "Spook" && codeOf(item) === code);
  const device = () => issue("cleanup.deviceTrigger");
  const legacy = () => issue("trigger_platform");
  const warning = await eventually(
    "Missing local cleanup diagnostics",
    () => device() && legacy(),
  );
  check(doc.getText(warning.range) === "platform", "Wrong legacy key range");
  const releaseNotes =
    "https://www.home-assistant.io/blog/2024/10/02/release-202410/" +
    "?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode";
  check(
    warning.code?.target?.toString(true) === releaseNotes,
    "Legacy trigger_platform does not link to the release notes",
  );
  async function checkFix() {
    await eventually("Missing manual platform rename", async () => {
      const actions = await commands.executeCommand(
        "vscode.executeCodeActionProvider",
        doc.uri,
        warning.range,
        "quickfix",
      );
      return actions?.some((action) => {
        if (
          action.title !== "Rename “platform” to “trigger”" ||
          action.edit?.size !== 1
        )
          return false;
        const edits = action.edit.get(doc.uri);
        return (
          edits.length === 1 &&
          edits[0].range.isEqual(warning.range) &&
          edits[0].newText === "trigger"
        );
      });
    });
    await eventually("Missing optional platform review", async () => {
      const actions = await commands.executeCommand(
        "vscode.executeCodeActionProvider",
        doc.uri,
        warning.range,
        "quickfix",
      );
      return actions?.some((action) => {
        if (
          action.title !== "Review platform → trigger…" ||
          action.isPreferred ||
          action.edit?.size !== 1
        )
          return false;
        const edits = action.edit.get(doc.uri);
        return (
          edits.length === 1 &&
          edits[0].range.isEqual(warning.range) &&
          edits[0].newText === "trigger"
        );
      });
    });
  }
  await checkFix();
  const settings = workspace.getConfiguration("spook.checks", doc.uri);
  const set = (key, value) =>
    settings.update(key, value, ConfigurationTarget.Workspace);
  const previous = (key) => settings.inspect(key)?.workspaceValue;
  const oldDevice = previous("deviceTriggers");
  const oldSyntax = previous("oldSyntax");
  try {
    await set("deviceTriggers", false);
    await eventually(
      "Device setting affected legacy diagnostics",
      () => !device() && legacy(),
    );
    await set("deviceTriggers", oldDevice);
    await eventually("Device warning did not return", device);
    await set("oldSyntax", false);
    await eventually(
      "Old syntax setting affected device diagnostics",
      () => device() && !legacy(),
    );
    await checkFix();
    check(
      doc.getText() === before,
      "Inspecting cleanup changed the automation",
    );
  } finally {
    await set("deviceTriggers", oldDevice);
    await set("oldSyntax", oldSyntax);
  }
  await eventually(
    "Cleanup diagnostics did not return",
    () => device() && legacy(),
  );
}

async function checkCardTypes(dashboard) {
  const text = dashboard.getText();
  const custom = "custom:solar-arc-card";
  const start = text.indexOf(custom);
  const end = text.indexOf("  - title: Other", start);
  const complete = (offset) =>
    vscode.commands.executeCommand(
      "vscode.executeCompletionItemProvider",
      dashboard.uri,
      dashboard.positionAt(offset),
    );
  await eventually("Missing built-in entities card completion", async () => {
    const choices = await complete(text.indexOf("tile") + 2);
    return choices?.items.some(
      (item) =>
        item.insertText === "entities" &&
        item.detail === "Dashboard card" &&
        item.range &&
        dashboard.getText(item.range.replacing ?? item.range) === "tile",
    );
  });
  const fields = await eventually(
    "Missing tile hide_state completion",
    async () => {
      const choices = await complete(text.indexOf("hide_stat:") + 4);
      const items = choices?.items.filter(
        (item) => item.detail === "Tile card",
      );
      return (
        items?.some(
          (item) =>
            item.insertText === "hide_state" &&
            item.range &&
            dashboard.getText(item.range.replacing ?? item.range) ===
              "hide_stat",
        ) && items
      );
    },
  );
  check(
    !fields.some(
      (item) =>
        (item.label.label ?? item.label) === "entity" ||
        item.insertText === "entity",
    ),
    "Tile completion repeated the existing entity field",
  );
  await eventually("Missing tile hide_state value completion", async () => {
    const choices = await complete(
      text.indexOf("hide_state: true") + "hide_state: tr".length,
    );
    return choices?.items.some(
      (item) =>
        item.detail === "Tile card" &&
        item.insertText === "false" &&
        item.range &&
        dashboard.getText(item.range.replacing ?? item.range) === "true",
    );
  });
  await eventually(
    "Missing calendar initial_view value completion",
    async () => {
      const choices = await complete(
        text.indexOf("initial_view: dayGridMonth") +
          "initial_view: dayGrid".length,
      );
      return choices?.items.some(
        (item) =>
          item.detail === "Calendar card" &&
          item.insertText === "listWeek" &&
          item.range &&
          dashboard.getText(item.range.replacing ?? item.range) ===
            "dayGridMonth",
      );
    },
  );
  for (const [field, detail] of [
    ["show_legend", "Energy usage graph card"],
    ["initial_view", "Calendar card"],
    ["image_entity", "Picture glance card"],
  ]) {
    await eventually(`Missing ${detail} completion for ${field}`, async () => {
      const choices = await complete(text.indexOf(field + ":") + 3);
      return choices?.items.some(
        (item) =>
          item.detail === detail &&
          item.insertText === field &&
          item.range &&
          dashboard.getText(item.range.replacing ?? item.range) === field,
      );
    });
  }
  await eventually("Missing shared energy collection completion", async () => {
    const choices = await complete(
      text.indexOf("energy_h\n") + "energy_h".length,
    );
    return choices?.items.some(
      (item) =>
        item.detail === "Energy collection" &&
        item.insertText === "energy_house" &&
        item.range &&
        dashboard.getText(item.range.replacing ?? item.range) === "energy_h",
    );
  });
  await eventually("Missing tile hide_state hover", async () => {
    const hovers = await vscode.commands.executeCommand(
      "vscode.executeHoverProvider",
      dashboard.uri,
      dashboard.positionAt(text.indexOf("hide_state:") + 4),
    );
    return hovers.some(
      (card) =>
        card.range &&
        dashboard.getText(card.range) === "hide_state" &&
        card.contents.some((content) => /state/i.test(content.value)),
    );
  });
  await eventually("Missing custom card type hover", async () => {
    const hovers = await vscode.commands.executeCommand(
      "vscode.executeHoverProvider",
      dashboard.uri,
      dashboard.positionAt(start + "custom:so".length),
    );
    return hovers.some(
      (card) =>
        card.range &&
        dashboard.getText(card.range) === custom &&
        card.contents.some((content) =>
          /custom card/i.test(content.value?.replaceAll("&nbsp;", " ")),
        ),
    );
  });
  const actions = async (offset) => {
    const choices = await complete(offset);
    return (
      choices?.items.filter(
        (item) =>
          item.insertText &&
          item.label.description === item.insertText &&
          item.kind === vscode.CompletionItemKind.EnumMember,
      ) ?? []
    );
  };
  const builtin = await actions(text.indexOf("toggle") + 3);
  check(
    builtin.some((item) => item.insertText === "navigate"),
    "Missing built-in dashboard gesture suggestions",
  );
  const nested = await actions(text.indexOf("navigat", start) + 3);
  check(
    !nested.length,
    "Dashboard gesture suggestions leaked into custom card options",
  );
  check(
    !vscode.languages.getDiagnostics(dashboard.uri).some((item) => {
      const offset = dashboard.offsetAt(item.range.start);
      return (
        item.source === "Spook" &&
        item.severity <= vscode.DiagnosticSeverity.Warning &&
        offset >= start &&
        offset < end
      );
    }),
    "Unexpected Spook warning in custom card",
  );
}

async function checkVisibility(dashboard) {
  const text = dashboard.getText();
  const condition = dashboard.positionAt(
    text.indexOf("condition: state") + "condition: st".length,
  );
  const stateKey = dashboard.positionAt(text.indexOf("state: 'on'") + 2);
  for (const [position, label] of [
    [condition, "numeric_state"],
    [stateKey, "state_not"],
  ]) {
    await eventually(
      "Missing dashboard visibility completion for " + label,
      async () => {
        const choices = await vscode.commands.executeCommand(
          "vscode.executeCompletionItemProvider",
          dashboard.uri,
          position,
        );
        return choices?.items.some(
          (item) => (item.label.label ?? item.label) === label,
        );
      },
    );
  }
  const weekday = dashboard.positionAt(text.indexOf("- fri") + 3);
  const days = await eventually(
    "Missing nested dashboard weekday completion",
    async () => {
      const choices = await vscode.commands.executeCommand(
        "vscode.executeCompletionItemProvider",
        dashboard.uri,
        weekday,
      );
      // Other YAML providers can also suggest words already in the file.
      const labels = choices?.items
        .filter((item) => item.detail === "Dashboard visibility")
        .map((item) => item.label.label ?? item.label);
      return labels?.includes("mon") && labels;
    },
  );
  check(
    !days.includes("tue"),
    "Dashboard visibility suggested a duplicate weekday",
  );
  await eventually("Missing dashboard state condition hover", async () => {
    const hovers = await vscode.commands.executeCommand(
      "vscode.executeHoverProvider",
      dashboard.uri,
      condition,
    );
    return hovers.some((card) => {
      if (!card.range || dashboard.getText(card.range) !== "state")
        return false;
      const help = card.contents.map((content) => content.value).join(" ");
      return /\bstate\b/i.test(help) && /\bentity\b/i.test(help);
    });
  });
}

async function checkIntegrationFix(doc) {
  const { commands, window, workspace } = vscode;
  const editor = await window.showTextDocument(doc);
  const before = doc.getText();
  const probe = [
    "",
    "rest_command:",
    "  porch:",
    "    urlx: !secret porch_url # keep",
    "http:",
    "  server_port: 65536 # keep",
    "",
  ].join(doc.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n");
  check(
    await editor.edit((edit) =>
      edit.insert(doc.positionAt(before.length), probe),
    ),
    "Could not insert temporary integration settings",
  );
  const portWarning = () =>
    vscode.languages
      .getDiagnostics(doc.uri)
      .find(
        (item) =>
          item.source === "Spook" &&
          item.code === "configuration.integration" &&
          item.message.includes("port number between 1 and 65535"),
      );
  const warning = await eventually(
    "Missing offline HTTP port warning",
    portWarning,
  );
  check(
    warning.severity === vscode.DiagnosticSeverity.Warning &&
      doc.getText(warning.range) === "65536",
    "Expected a warning on the port value alone",
  );
  const edit = await checkKeyFix(
    doc,
    "configuration.integration",
    "Change",
    "urlx",
    "url",
  );
  check(await workspace.applyEdit(edit), "Could not apply the integration fix");
  check(
    doc.isDirty && doc.getText() === before + probe.replace("urlx:", "url:"),
    "Integration fix changed more than the option key",
  );
  await commands.executeCommand("undo");
  check(
    doc.getText() === before + probe,
    "Undo did not restore the option typo",
  );
  await commands.executeCommand("undo");
  await eventually(
    "Integration probe left edits",
    () => doc.getText() === before && !doc.isDirty,
  );
  await eventually("HTTP port warning survived undo", () => !portWarning());
}

async function checkKeyFix(doc, code, title, typo, correction) {
  const before = doc.getText();
  const issue = await eventually("Missing warning for " + typo, () =>
    vscode.languages
      .getDiagnostics(doc.uri)
      .find(
        (item) =>
          item.source === "Spook" &&
          item.code === code &&
          item.severity === vscode.DiagnosticSeverity.Warning &&
          doc.getText(item.range) === typo,
      ),
  );
  const reason = "Missing fix or matching review for " + typo;
  const edit = await eventually(reason, async () => {
    // Another YAML provider can cancel the request while diagnostics refresh.
    // Retry this read-only probe within the same deadline.
    const actions = await vscode.commands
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
    const direct = actions?.find(
      (action) => action.title === `${title} “${typo}” to “${correction}”`,
    );
    const review = actions?.find(
      (action) => action.title === `Review “${typo}” → “${correction}”…`,
    );
    if (
      direct?.edit?.size !== 1 ||
      review?.edit?.size !== 1 ||
      review.isPreferred
    )
      return false;
    const edits = direct.edit.get(doc.uri);
    const preview = review.edit.get(doc.uri);
    return (
      edits.length === 1 &&
      edits[0].range.isEqual(issue.range) &&
      edits[0].newText === correction &&
      preview.length === 1 &&
      preview[0].range.isEqual(edits[0].range) &&
      preview[0].newText === edits[0].newText &&
      direct.edit
    );
  });
  check(
    doc.getText() === before,
    "Inspecting the fix for " + typo + " changed the document",
  );
  return edit;
}

async function checkLocalTheme(dashboard, config) {
  const { commands } = vscode;
  const name = "AuroraMist";
  const use = dashboard.positionAt(dashboard.getText().indexOf(name) + 3);
  const declaration = config.positionAt(config.getText().indexOf(name) + 3);
  await eventually("Missing local theme completion in dashboard", async () => {
    const choices = await commands.executeCommand(
      "vscode.executeCompletionItemProvider",
      dashboard.uri,
      use,
    );
    return choices?.items.some(
      (item) =>
        (item.label.label ?? item.label) === name &&
        item.detail?.includes("Local YAML"),
    );
  });
  await eventually("Missing Local YAML hover on dashboard theme", async () => {
    const hovers = await commands.executeCommand(
      "vscode.executeHoverProvider",
      dashboard.uri,
      use,
    );
    return hovers.some(
      (card) =>
        card.range &&
        dashboard.getText(card.range) === name &&
        card.contents.some((content) =>
          content.value?.replaceAll("&nbsp;", " ").includes("Local YAML"),
        ),
    );
  });
  await eventually(
    "Dashboard theme did not resolve to configuration.yaml",
    async () => {
      const definitions = await commands.executeCommand(
        "vscode.executeDefinitionProvider",
        dashboard.uri,
        use,
      );
      return definitions.some(
        (location) =>
          location.uri?.toString() === config.uri.toString() &&
          location.range.contains(declaration) &&
          config.getText(location.range) === name,
      );
    },
  );
  await eventually(
    "Theme references did not include the dashboard view",
    async () => {
      const locations = await commands.executeCommand(
        "vscode.executeReferenceProvider",
        config.uri,
        declaration,
      );
      return locations.some(
        (location) =>
          location.uri?.toString() === dashboard.uri.toString() &&
          location.range.contains(use) &&
          dashboard.getText(location.range) === name,
      );
    },
  );
}

async function checkAnchors(doc) {
  const { commands, window, languages } = vscode;
  const editor = await window.showTextDocument(doc);
  const before = doc.getText();
  const alias = doc.positionAt(before.indexOf("*defaults") + 2);
  const definition = doc.positionAt(before.indexOf("&defaults") + 1);
  await eventually("Missing YAML anchor definition", async () => {
    const locations = await commands.executeCommand(
      "vscode.executeDefinitionProvider",
      doc.uri,
      alias,
    );
    return locations?.some(
      (location) =>
        location.uri?.toString() === doc.uri.toString() &&
        location.range.contains(definition),
    );
  });
  const suggestions = await commands.executeCommand(
    "vscode.executeCompletionItemProvider",
    doc.uri,
    alias,
  );
  check(
    suggestions.items.some(
      (item) =>
        item.label === "defaults" && item.detail?.includes("YAML anchor"),
    ),
    "Missing YAML alias suggestion",
  );
  const rename = await commands.executeCommand(
    "vscode.executeDocumentRenameProvider",
    doc.uri,
    alias,
    "settings",
  );
  const edits = rename?.get(doc.uri);
  check(
    edits?.length === 3 &&
      edits.every(
        (edit) =>
          doc.getText(edit.range) === "defaults" && edit.newText === "settings",
      ),
    "Rename missed an alias",
  );
  await commands.executeCommand("spook.formatConfiguration");
  check(
    doc.getText().includes("alias: Welcome") &&
      doc.getText().includes("<<: *defaults") &&
      doc.getText().includes("&defaults"),
    "Formatter changed YAML anchors or skipped the file",
  );
  await commands.executeCommand("undo");
  check(doc.getText() === before, "YAML formatting undo failed");
  const at = before.indexOf("*defaults");
  await editor.edit((edit) =>
    edit.replace(
      new vscode.Range(doc.positionAt(at + 1), doc.positionAt(at + 9)),
      "missing",
    ),
  );
  const flagged = () =>
    languages
      .getDiagnostics(doc.uri)
      .some(
        (item) =>
          item.source === "Spook" &&
          item.code === "alias.reference" &&
          item.severity === vscode.DiagnosticSeverity.Error &&
          doc.getText(item.range) === "*missing",
      );
  await eventually("Missing alias had no error", flagged);
  await commands.executeCommand("undo");
  await eventually("Stale missing alias error", () => !flagged());
}

async function checkPackage(doc, expectHelp) {
  const { commands, window } = vscode;
  const editor = await window.showTextDocument(doc);
  const before = doc.getText();
  for (const key of ["template", "use_blueprint", "path", "input"])
    await expectHelp(doc, key);
  await eventually("Missing template blueprint outline", async () => {
    const symbols = await commands.executeCommand(
      "vscode.executeDocumentSymbolProvider",
      doc.uri,
    );
    return symbols.some((symbol) =>
      symbol.children?.some((child) =>
        child.name.includes("inverted_binary_sensor"),
      ),
    );
  });
  for (const [word, name] of [
    ["inverted_binary_sensor", "Invert a binary sensor"],
    ["reference_entity", "Binary sensor to be inverted"],
  ]) {
    const pos = doc.positionAt(before.indexOf(word) + 2);
    const hovers = await commands.executeCommand(
      "vscode.executeHoverProvider",
      doc.uri,
      pos,
    );
    check(
      hovers.some((h) =>
        h.contents.some((c) =>
          c.value?.replaceAll("&nbsp;", " ").includes(name),
        ),
      ),
      "Missing local blueprint hover for " + word,
    );
    const locations = await commands.executeCommand(
      "vscode.executeDefinitionProvider",
      doc.uri,
      pos,
    );
    check(
      locations.some((loc) =>
        loc.uri?.path.endsWith(
          "blueprints/template/homeassistant/inverted_binary_sensor.yaml",
        ),
      ),
      "Missing template blueprint definition for " + word,
    );
  }
  for (const [line, label] of [
    ["auto", "automation"],
    ["template:\n  - use_", "use_blueprint"],
    ["template:\n  - sensor:\n      - sta", "state"],
    [
      "template:\n  - use_blueprint:\n      path: homeassistant/inverted_binary_sensor.yaml\n      input:\n        ref",
      "reference_entity",
    ],
  ]) {
    await editor.edit((edit) =>
      edit.replace(
        new vscode.Range(doc.positionAt(0), doc.positionAt(before.length)),
        line,
      ),
    );
    await eventually("Missing package completion for " + label, async () => {
      const result = await commands.executeCommand(
        "vscode.executeCompletionItemProvider",
        doc.uri,
        doc.positionAt(line.length),
      );
      if (
        label === "use_blueprint" &&
        !result.items.some(
          (item) =>
            item.insertText?.value?.includes("use_blueprint:") &&
            item.insertText.value.includes("input:"),
        )
      )
        return false;
      return result.items.some(
        (item) =>
          item.label === label && item.insertText?.startsWith?.(label + ":"),
      );
    });
    await commands.executeCommand("undo");
    check(doc.getText() === before, "Undo failed on package probe");
  }
}

async function checkTemplateEntity(doc) {
  const { commands, window, languages } = vscode;
  const editor = await window.showTextDocument(doc);
  const text = doc.getText();
  for (const word of ["room", "to_state"]) {
    const pos = doc.positionAt(text.lastIndexOf(word) + 1);
    await eventually("Missing template entity hover for " + word, async () => {
      const cards = await commands.executeCommand(
        "vscode.executeHoverProvider",
        doc.uri,
        pos,
      );
      return cards.some(
        (card) => card.range && doc.getText(card.range) === word,
      );
    });
    const items = await commands.executeCommand(
      "vscode.executeCompletionItemProvider",
      doc.uri,
      pos,
    );
    check(
      items.items.some((item) => item.label === word),
      "Missing entity completion for " + word,
    );
  }
  await eventually("Missing template block variable definition", async () => {
    const definitions = await commands.executeCommand(
      "vscode.executeDefinitionProvider",
      doc.uri,
      doc.positionAt(text.lastIndexOf("room") + 1),
    );
    return definitions.some(
      (loc) => loc.range?.start.line === 5 && doc.getText(loc.range) === "room",
    );
  });
  const start = text.lastIndexOf("state:");
  check(
    await editor.edit((edit) => edit.insert(doc.positionAt(start + 5), "e")),
    "Cannot edit sensor state key",
  );
  const problem = () =>
    languages
      .getDiagnostics(doc.uri)
      .some(
        (item) =>
          item.code === "template.configuration" &&
          item.severity === vscode.DiagnosticSeverity.Error &&
          doc.getText(item.range) === "statee",
      );
  await eventually("Missing template entity error", problem);
  await commands.executeCommand("undo");
  await eventually("Stale template entity error", () => !problem());
}

async function highlightedFunction(doc, name) {
  const request = (suffix) =>
    vscode.commands.executeCommand(
      "vscode.provideDocumentSemanticTokens" + suffix,
      doc.uri,
    );
  const legend = await request("Legend");
  if (!legend?.tokenTypes.includes("function")) return false;
  const tokens = await request("");
  if (!tokens) return false;
  const position = doc.positionAt(doc.getText().indexOf(name + "("));
  let line = 0,
    column = 0;
  for (let i = 0; i < tokens.data.length; i += 5) {
    const [lines, delta, length, type] = tokens.data.subarray(i, i + 4);
    line += lines;
    column = lines ? delta : column + delta;
    if (line === position.line && column === position.character)
      return length === name.length && legend.tokenTypes[type] === "function";
  }
  return false;
}
