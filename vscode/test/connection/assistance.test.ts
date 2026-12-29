import assert from "node:assert/strict";
import test from "node:test";

import type { ExtensionContext, QuickPickItem } from "vscode";

import manifest from "../../package.json" with { type: "json" };
import messages from "../../package.nls.json" with { type: "json" };
import type { Remote } from "../../src/connection/session.ts";
import { fakeVscode } from "../fake-vscode.ts";
import { fakeRemote } from "../home.ts";

const { commands, env, window, workspace } = fakeVscode({
  Uri: {
    parse: String,
    joinPath: (base, path) => new URL(path, base).href,
  },
});

const { showAssistance } = await import("../../src/connection/assistance.ts");

type Row = QuickPickItem & { action: string };
function host() {
  const calls: unknown[][] = [];
  const state = {
    home: undefined as Remote | undefined,
    status: "offered" as const,
    checks: 0,
    reads: 0,
    aiDisabled: false,
    enabled: undefined as boolean | undefined,
    configuration: false,
    ownerConnected: false,
    topics: [] as string[],
    unpublished: false,
    registered: new Set(
      manifest.contributes.languageModelTools.map((tool) => tool.name),
    ),
    choose: "",
    rows: [] as Row[],
    onPick: () => {},
  };
  workspace.isTrusted = true;
  workspace.getConfiguration = () => ({
    get: (key: string, fallback: boolean) =>
      key === "disableAIFeatures"
        ? state.aiDisabled
        : (state.enabled ?? fallback),
  });
  window.activeTextEditor = undefined;
  window.showQuickPick = (rows: Row[]) => {
    if (rows[0]?.label === "Overview") return rows[0];
    state.rows = rows;
    state.onPick();
    return rows.find((row) => row.action === state.choose);
  };
  commands.executeCommand = (...args: unknown[]) => {
    calls.push(args);
  };
  env.openExternal = (url: string) => {
    calls.push(["external", url]);
    return true;
  };
  const open = () =>
    showAssistance(
      {
        extensionUri: "file:///extension/",
        extension: { packageJSON: manifest },
      } as unknown as ExtensionContext,
      () => state.home,
      async () => {
        state.checks++;
        return state.status;
      },
      () => {
        state.reads++;
        return {
          configuration: state.configuration,
          ownerConnected: state.ownerConnected,
          topics: state.topics,
          unpublished: state.unpublished,
          editorTools: state.registered,
        };
      },
    );
  return {
    state,
    open,
    calls,
    row: (action: string) => state.rows.find((item) => item.action === action)!,
  };
}
test("offline discovery is visible before connecting and cancel has no side effects", async () => {
  assert.match(messages["welcome.home"], /command:spook\.aiAssistance/);
  assert.ok(
    manifest.contributes.commands.some(
      (item) => item.command === "spook.aiAssistance",
    ),
  );
  assert.ok(
    !manifest.contributes.menus.commandPalette.some(
      (item) => String(item.command) === "spook.aiAssistance",
    ),
  );
  const { open, row, state, calls } = host();
  await open();
  assert.equal(row("skill").description, "Bundled");
  assert.equal(row("mcp").description, "Disconnected");
  assert.equal(row("tools").description, "Enabled");
  state.enabled = false;
  await open();
  assert.equal(row("tools").description, "Disabled");
  assert.equal(state.checks, 0);
  assert.deepEqual(calls, []);
  state.choose = "mcp";
  await open();
  assert.deepEqual(calls, [["spook.connect"]]);
});
test("global AI opt-out takes precedence and opens the relevant setting", async () => {
  const { open, state, calls, row } = host();
  state.aiDisabled = true;
  state.choose = "tools";
  await open();
  assert.equal(row("tools").description, "Disabled");
  assert.deepEqual(calls, [
    ["workbench.action.openSettings", "chat.disableAIFeatures"],
  ]);
});
test("restricted mode skips document and server inspection", async () => {
  const { open, state, calls, row } = host();
  workspace.isTrusted = false;
  state.home = { name: "Home" } as Remote;
  state.enabled = true;
  state.choose = "trust";
  await open();
  assert.equal(state.reads + state.checks, 0);
  assert.equal(row("tools").description, "Disabled");
  assert.deepEqual(calls, [["workbench.trust.manage"]]);
});
test("only registered tools for the current editing mode are listed", async () => {
  const { open, state, calls, row } = host();
  state.enabled = true;
  state.unpublished = true;
  state.topics = ["automation"];
  window.activeTextEditor = { document: { uri: { scheme: "spook" } } };
  await open();
  assert.match(row("instructions").detail!, /Unpublished/);
  assert.equal(
    row("tools").detail,
    "#spookContext · #spookValidate · #spookValidateProposal · #spookSelection · #spookDraftDiff · #spookScenario · #spookStageProposal",
  );
  state.configuration = true;
  state.unpublished = false;
  window.activeTextEditor.document.uri.scheme = "spook-config";
  state.registered.delete("spook_validate_document");
  await open();
  assert.match(row("instructions").detail!, /directly/);
  assert.equal(
    row("tools").detail,
    "#spookContext · #spookReferences · #spookValidateProposal · #spookSelection · #spookProject · #spookImpact · #spookHealth · #spookScenario · #spookStageProposal",
  );
  state.configuration = false;
  window.activeTextEditor.document.uri.scheme = "spook-trace";
  await open();
  assert.equal(row("tools").detail, "#spookTrace");
  state.registered.clear();
  state.choose = "tools";
  await open();
  assert.equal(row("tools").description, "Unavailable");
  assert.deepEqual(calls, [
    ["workbench.action.openSettings", "spook.ai.editorTools"],
  ]);
});
test("MCP is offered independently of document instructions and a switched account invalidates selection", async () => {
  const { open, state, calls, row } = host();
  state.home = { name: "Home" } as Remote;
  state.choose = "mcp";
  state.onPick = () => {
    state.home = { name: "Home" } as Remote;
  };
  await open();
  assert.equal(row("instructions").description, "Bundled");
  assert.equal(row("skill").description, "Matches current context");
  assert.match(row("mcp").detail!, /offered/);
  assert.deepEqual(calls, []);
  const pending = open();
  state.home = undefined;
  state.rows = [];
  await pending;
  assert.deepEqual(state.rows, []);
});
test("previews use the packaged files and only the installation guide opens an external URL", async () => {
  const { open, state, calls } = host();
  for (const action of ["skill", "instructions", "guide"]) {
    state.choose = action;
    await open();
  }
  assert.deepEqual(calls.slice(0, 2), [
    [
      "markdown.showPreviewToSide",
      "file:///extension/dist/skills/home-assistant/SKILL.md",
    ],
    [
      "markdown.showPreviewToSide",
      "file:///extension/instructions/home-assistant.instructions.md",
    ],
  ]);
  assert.match(String(calls[2][1]), /^https:\/\/spook\.boo\/agent-skill\?/);
});

test("the agent is left out in the folder of a home, where Copilot cannot use it", async () => {
  const { open, row } = host();
  const folder = (scheme: string) => ({ uri: { scheme } });
  try {
    workspace.workspaceFolders = [folder("spook-config")];
    await open();
    assert.equal(row("agent"), undefined);
    assert.ok(row("workflows"));

    // VS Code calls a window virtual only when all of its folders are.
    workspace.workspaceFolders = [folder("file"), folder("spook-config")];
    await open();
    assert.ok(row("agent"));
  } finally {
    workspace.workspaceFolders = undefined;
  }
});

test("agent and workflow previews open packaged Markdown without sending chat requests", async () => {
  const { state, open, calls } = host();
  state.choose = "agent";
  await open();
  assert.deepEqual(calls.shift(), [
    "markdown.showPreviewToSide",
    "file:///extension/agents/spook.agent.md",
  ]);
  const [, ...workflows] = manifest.contributes.chatSkills;
  let pick = "";
  window.showQuickPick = (rows: Row[]) => {
    if (rows[0].action) return rows.find((row) => row.action === "workflows");
    assert.deepEqual(
      rows.map((row) => row.label),
      [
        "/spook-design",
        "/spook-review",
        "/spook-diagnose",
        "/spook-migrate",
        "/spook-dashboard",
      ],
    );
    assert.ok(rows.every((row) => row.description));
    return rows.find((row) => row.label === pick);
  };
  await open();
  assert.deepEqual(calls, []);
  for (const { path } of workflows) {
    pick = "/" + path.split("/").at(-2);
    await open();
    assert.deepEqual(calls.shift(), [
      "markdown.showPreviewToSide",
      new URL(path, "file:///extension/").href,
    ]);
  }
  assert.deepEqual(calls, []);
});

test("instruction previews distinguish matching topics and never open chat", async () => {
  const { state, open, calls } = host();
  state.configuration = true;
  state.topics = ["packages", "script"];
  window.activeTextEditor = { document: { uri: { scheme: "spook-config" } } };
  let matches: string[] = [];
  window.showQuickPick = (rows: Row[]) => {
    if (rows[0].action)
      return rows.find((row) => row.action === "instructions");
    matches = rows
      .filter((row) => row.description === "Matches current context")
      .map((row) => row.label);
    assert.ok(rows.every((row) => row.label));
    return rows.find((row) => row.label === "Script");
  };
  await open();
  assert.deepEqual(matches, ["Overview", "Script", "Packages", "Remote YAML"]);
  assert.deepEqual(calls.shift(), [
    "markdown.showPreviewToSide",
    "file:///extension/instructions/script.instructions.md",
  ]);
  workspace.isTrusted = false;
  await open();
  assert.deepEqual(matches, []);
});

test("current availability separates an unrelated connection from the document owner", async () => {
  const { state, open, calls } = host();
  state.home = fakeRemote({ capabilities: ["editor.validate", "xray.browse"] });
  state.configuration = true;
  state.topics = ["script"];
  state.choose = "context";
  window.activeTextEditor = { document: { uri: { scheme: "file" } } };
  const item = (name: string) => state.rows.find((x) => x.label === name);
  await open();
  assert.equal(item("Validation")?.description, "Unavailable");
  assert.equal(item("#spookScenario"), undefined);
  assert.ok(item("#spookImpact"));
  state.ownerConnected = true;
  state.topics = ["automation"];
  await open();
  assert.equal(item("Validation")?.description, "Enabled");
  assert.equal(item("Templates")?.description, "Unavailable");
  assert.equal(item("X-ray")?.description, "Enabled");
  assert.ok(item("#spookScenario"));
  assert.deepEqual(calls, []);
});

test("inspect backend permissions on demand without exposing instructions or inferring MCP access", async () => {
  const { state, open } = host();
  let reads = 0;
  state.home = fakeRemote({
    name: "Test",
    home: "https://example.org/prefix/",
    async request(command: string) {
      reads++;
      assert.equal(command, "spook/agent_tools/list");
      return {
        instructions: "private",
        look_only: true,
        groups_off: ["delete"],
        tools: [
          { name: "spook__overview", kind: "looks", handed_out: true },
          {
            name: "spook__save_config",
            kind: "changes",
            handed_out: false,
            on: true,
          },
          {
            name: "spook__delete_config",
            kind: "removes",
            group: "delete",
            handed_out: false,
          },
          { name: "private", kind: "looks", handed_out: true },
        ],
      };
    },
  });
  await open();
  assert.equal(reads, 0);
  state.choose = "backend";
  await open();
  assert.equal(reads, 1);
  assert.deepEqual(
    state.rows.map((r) => [r.label, r.description, r.detail]),
    [
      ["spook__delete_config", "Disabled", "Can delete · Group disabled"],
      ["spook__overview", "Enabled", "Read only"],
      ["spook__save_config", "Disabled", "Can modify · Read-only mode"],
      ["$(settings-gear) Manage agent permissions", "Test", undefined],
    ],
  );
  state.onPick = () => {
    state.home = undefined;
  };
  await open();
  assert.equal(reads, 1);
});

test("permission management opens only the selected home’s agent settings", async () => {
  const { state, open, calls } = host();
  state.home = fakeRemote({
    home: "https://example.org/base/",
    name: "Home",
    request: async () => ({
      tools: [
        {
          name: "spook__overview",
          kind: "looks",
          handed_out: false,
          on: false,
        },
      ],
    }),
  });
  state.choose = "backend";
  window.showQuickPick = (rows: Row[]) => {
    if (rows.some((row) => row.action === "backend"))
      return rows.find((row) => row.action === "backend");
    assert.equal(rows[0].detail, "Read only · Tool disabled");
    return rows.at(-1);
  };
  await open();
  assert.deepEqual(calls, [
    ["external", "https://example.org/base/spook/settings/agents"],
  ]);
});
