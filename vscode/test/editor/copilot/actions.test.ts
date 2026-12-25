import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext } from "vscode";

import manifest from "../../../package.json" with { type: "json" };

const api =
  "data:text/javascript," +
  encodeURIComponent(`
 export const commands={}, languages={}, workspace={}, window={};
 export const CodeActionKind={QuickFix:"quickfix"};
 export class CodeAction {constructor(title,kind){this.title=title;this.kind=kind}}
`);
const { commands, languages, workspace, window } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { registerCopilotActions } =
  await import("../../../src/editor/copilot/actions.ts");
hooks.deregister();

function host(scheme = "file") {
  const doc = {
    version: 3,
    uri: { scheme, path: "/private.yaml", toString: () => scheme + ":private" },
    languageId: "yaml",
    getText: () => "alias: private",
  };
  const selection = {
    start: { line: 2 },
    end: { line: 6, character: 0 },
    isEmpty: false,
    isEqual: (other: unknown) => other === selection,
  };
  const draft = { original: "alias: old", kind: "automation" };
  const state = {
    disabled: false,
    tools: true,
    choice: "selected",
    dashboard: false,
    topic: "automation",
    change: () => {},
    fallback: "",
    warning: "",
    reject: false,
  };
  const calls: { query: string; isPartialQuery: boolean }[] = [];
  window.activeTextEditor = { document: doc, selection };
  window.showQuickPick = (options: { label: string }[]) => {
    state.change();
    return options.find((o) => o.label.includes(state.choice));
  };
  window.showWarningMessage = (message: string) => (state.warning = message);
  window.showInputBox = ({ value }: { value: string }) =>
    (state.fallback = value);
  workspace.isTrusted = true;
  workspace.getConfiguration = (group: string) => ({
    get: () => (group === "chat" ? state.disabled : state.tools),
  });
  commands.registerCommand = (name: string, handler: unknown) =>
    (commands[name] = handler);
  commands.executeCommand = (
    name: string,
    opts: { query: string; isPartialQuery: boolean },
  ) => {
    assert.equal(name, "workbench.action.chat.open");
    calls.push(opts);
    if (state.reject) throw Error("unsupported");
  };
  languages.registerCodeActionsProvider = (_: unknown, provider: unknown) =>
    (languages.provider = provider);
  registerCopilotActions(
    {
      subscriptions: [],
      extension: { packageJSON: manifest },
    } as unknown as ExtensionContext,
    {
      lookup: () => (scheme === "spook" ? draft : undefined),
      configuration: () => scheme === "file",
      dashboard: () => state.dashboard,
      topics: () => state.topic,
      tools: new Set(
        manifest.contributes.languageModelTools.map((x) => x.name),
      ),
    } as unknown as Parameters<typeof registerCopilotActions>[1],
  );
  return { calls, state, doc, ask: commands["spook.askCopilot"] };
}

test("editor menu stages a localized question with line numbers, no file attachment or submission", async () => {
  const { ask, calls, state } = host();
  await ask();
  assert.deepEqual(Object.keys(calls[0]).sort(), ["isPartialQuery", "query"]);
  assert.equal(calls[0].isPartialQuery, true);
  assert.match(calls[0].query, /Lines 3–6/);
  assert.match(calls[0].query, /#spookContext/);
  assert.doesNotMatch(calls[0].query, /#spookSelection|#spookValidate/);
  assert.doesNotMatch(calls[0].query, /private/);
  state.choice = "depends";
  await ask();
  assert.match(calls[1].query, /#spookReferences/);
  assert.doesNotMatch(calls[1].query, /#spookProject/);
  state.tools = false;
  await ask();
  assert.doesNotMatch(calls[2].query, /#spook/);
  state.dashboard = true;
  state.choice = "dashboard";
  await ask();
  assert.match(calls[3].query, /dashboard/);
});

test("cancel, stale editor, credentials, disabled AI and restricted workspaces do not open chat", async () => {
  const { doc, state, calls, ask } = host();
  state.choice = "cancel";
  await ask();
  state.choice = "selected";
  state.change = () => doc.version++;
  await ask();
  state.change = () => {};
  doc.uri.path = "/secrets.yaml";
  await ask();
  doc.uri.path = "/test.yaml";
  state.disabled = true;
  await ask();
  state.disabled = false;
  workspace.isTrusted = false;
  await ask();
  workspace.isTrusted = true;
  doc.getText = () => "password: private";
  await ask();
  assert.match(state.warning, /credentials/);
  assert.deepEqual(calls, []);
});

test("diagnostic quick fix ignores unrelated providers and discards stale issues", async () => {
  const { calls, doc } = host();
  const issue = {
    range: { intersection: () => true, start: { line: 8 } },
    source: "Other",
    message: "private",
  };
  const actions = () =>
    languages.provider.provideCodeActions(
      doc,
      {},
      { diagnostics: [issue] },
      {},
    );
  assert.equal(actions(), undefined);
  issue.source = "Spook";
  const [action] = actions();
  assert.equal(action.isPreferred, undefined);
  const run = () =>
    commands[action.command.command](...action.command.arguments);
  await run();
  assert.match(calls[0].query, /Line 9.*#spookValidate/);
  assert.doesNotMatch(calls[0].query, /private/);
  doc.version++;
  await run();
  assert.equal(calls.length, 1);
});

test("managed drafts, traces, templates and unavailable chat", async () => {
  const draft = host("spook");
  draft.state.choice = "unpublished";
  await draft.ask();
  assert.match(draft.calls[0].query, /#spookDraftDiff/);
  const trace = host("spook-trace");
  await trace.ask();
  assert.match(trace.calls[0].query, /#spookTrace/);
  const template = host("untitled");
  template.doc.languageId = "spook-jinja";
  template.state.reject = true;
  await template.ask();
  assert.equal(template.calls.length, 1);
  assert.equal(template.state.fallback, template.calls[0].query);
  assert.match(template.state.fallback, /template/);
});

test("ask about project conventions only in a recognized configuration file", async () => {
  const file = host();
  file.state.choice = "conventions";
  await file.ask();
  assert.match(file.calls[0].query, /#spookProject/);
  const draft = host("spook");
  draft.state.choice = "conventions";
  await draft.ask();
  assert.deepEqual(draft.calls, []);
});

test("project and automation prompts reference the matching read-only tools", async () => {
  const { state, calls, ask } = host();
  for (const [choice, tool] of [
    ["Review Home Assistant YAML", "spookContext"],
    ["impact", "spookImpact"],
    ["configuration problems", "spookHealth"],
    ["restart", "spookScenario"],
  ]) {
    state.choice = choice;
    await ask();
    assert.ok(calls.at(-1)?.query.includes("#" + tool));
    if (tool === "spookHealth")
      assert.doesNotMatch(calls.at(-1)!.query, /#spookProject/);
    if (tool === "spookContext")
      assert.doesNotMatch(calls.at(-1)!.query, /#spookValidate/);
    assert.equal(calls.at(-1)?.isPartialQuery, true);
  }
});

test("offer script impact and automation timing only in matching project sections", async () => {
  const { state, calls, ask } = host();
  state.topic = "packages script";
  state.choice = "restart";
  await ask();
  assert.equal(calls.length, 0);
  state.choice = "impact";
  await ask();
  assert.equal(calls.length, 1);
  state.topic = "dashboard";
  await ask();
  assert.equal(calls.length, 1);
});

test("offer a checked proposal from a diagnostic or the editor without sending the message or file", async () => {
  const { doc, state, calls, ask } = host();
  const actions = () =>
    languages.provider.provideCodeActions(
      doc,
      {},
      {
        diagnostics: [
          {
            range: { intersection: () => true, start: { line: 3 } },
            source: "Home Assistant",
            message: "private",
          },
        ],
      },
      {},
    );
  const [explain, fix] = actions();
  // Naming the diagnostic would list these above the direct fixes.
  assert.equal(explain.diagnostics, undefined);
  assert.equal(fix.diagnostics, undefined);
  assert.equal(fix.title, "Propose a fix for review");
  const run = () => commands[fix.command.command](...fix.command.arguments);
  await run();
  assert.match(calls[0].query, /Line 4.*#spookContext.*#spookStageProposal/);
  assert.equal(calls[0].isPartialQuery, true);
  assert.doesNotMatch(calls[0].query, /private|Explain in chat only/);
  state.choice = "Propose";
  await ask();
  assert.match(calls[1].query, /Do not edit files/);
  state.tools = false;
  assert.equal(actions().length, 1);
  await run();
  await ask();
  assert.equal(calls.length, 2);
});
test("an automation simulation opens locally, without a chat request", async () => {
  const { state, ask } = host();
  state.choice = "Simulate a Restart, Reload or Second Trigger";
  const executed: string[] = [];
  commands.executeCommand = (name: string) => executed.push(name);
  await ask();
  assert.deepEqual(executed, ["spook.automationSimulation"]);
});
