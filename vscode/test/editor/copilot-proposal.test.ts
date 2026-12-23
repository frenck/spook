import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import { project } from "../../src/editor/configuration/project.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const commands={},env={},window={},workspace={},EndOfLine={CRLF:2};
export class Range {constructor(start,end){this.start=start;this.end=end}}
export function registerYamlReview(){return (...args)=>window.review(...args)}
`);
const { commands, env, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode" || name === "./yaml/review.ts"
      ? { shortCircuit: true, url: api }
      : next(name, ctx);
  },
});
const { proposalYaml } =
  await import("../../src/editor/copilot-replacement.ts");
const { registerProposalReview } =
  await import("../../src/editor/copilot-proposal.ts");
hooks.deregister();

test("clipboard accepts a single YAML block, preserving indentation and secret references", () => {
  assert.equal(proposalYaml("  a: b\n", "\r\n"), "  a: b\r\n");
  assert.equal(
    proposalYaml("```yaml\r\n  token: !secret name\r\n```\n", "\n"),
    "  token: !secret name",
  );
  for (const bad of [
    "",
    "password: secret",
    "a".repeat(100001),
    "```json\n{}\n```",
    "Explanation\n```yaml\na\n```",
    "```yaml\na\n```\n```yaml\nb\n```",
  ])
    assert.equal(proposalYaml(bad, "\n"), undefined);
});

const before = "alias: Window\ntriggers: []\nactions: []\nmode: single\n";
const after = before.replace("single", "restart");
const address = "spook://hall/automation.yaml";
async function host(scheme = "spook") {
  const doc = {
    uri: { scheme, path: "/automation.yaml", toString: () => address },
    version: 1,
    isClosed: false,
    getText: () => before,
    positionAt: (i: number) => i,
    offsetAt: (i: number) => i,
  };
  const selection = {
    start: 7,
    end: 13,
    active: 1,
    isEmpty: true,
    isEqual: (o: unknown) => o === selection,
  };
  const state = {
    approved: true,
    text: after,
    preview: "",
    message: "",
    canApply: false,
    edits: [] as string[],
    reads: 0,
    change: () => {},
  };
  const draft = {
    kind: "automation",
    revision: "a",
    conflict: false,
    busy: false,
  };
  workspace.isTrusted = true;
  window.activeTextEditor = {
    document: doc,
    selection,
    selections: [selection],
    edit: (f: (e: unknown) => void) => {
      f({
        replace: (range: { start: number; end: number }, text: string) =>
          state.edits.push(
            before.slice(0, range.start) + text + before.slice(range.end),
          ),
      });
      return true;
    },
  };
  window.showWarningMessage = () => {};
  window.review = async (
    _: unknown,
    _title: string,
    next: string,
    _current: unknown,
    message: string,
    canApply: boolean,
  ) => {
    state.preview = next;
    state.message = message;
    state.canApply = canApply;
    state.change();
    return state.approved;
  };
  env.clipboard = {
    readText: async () => {
      state.reads++;
      return state.text;
    },
  };
  const ready: (string[] | false)[] = [];
  workspace.getConfiguration = () => ({
    get: (_key: string, fallback: boolean) => fallback,
  });
  commands.executeCommand = (
    command: string,
    key: string,
    value: string[] | false,
  ) => {
    assert.equal(command, "setContext");
    assert.equal(key, "spook.proposalReady");
    ready.push(value);
  };
  window.showInformationMessage = async () => undefined;
  let run!: () => Promise<void>;
  let consume!: () => Promise<void>;
  commands.registerCommand = (name: string, handler: typeof run) => {
    if (name === "spook.reviewProposal") run = handler;
    else {
      assert.equal(name, "spook.reviewStagedProposal");
      consume = handler;
    }
    return { dispose() {} };
  };
  const data = await project({
    async list() {
      return [
        { name: "configuration.yaml", directory: false },
        { name: "automation.yaml", directory: false },
      ];
    },
    async read(path) {
      return path === "configuration.yaml"
        ? "automation: !include automation.yaml"
        : before;
    },
  });
  const editor = {
    lookup: () => (scheme === "spook" ? draft : undefined),
    current: () => undefined,
    source: async () => ({
      current: () => true,
      data,
      path: "automation.yaml",
    }),
  };
  const subscriptions: { dispose(): void }[] = [];
  const stage = registerProposalReview(
    { subscriptions } as unknown as ExtensionContext,
    editor as unknown as Parameters<typeof registerProposalReview>[1],
  );
  return {
    state,
    run,
    draft,
    doc,
    selection,
    stage,
    consume,
    ready,
    dispose: () => subscriptions.at(-1)?.dispose(),
  };
}

test("only an approved matching revision receives the reviewed document or selection", async () => {
  const { state, run, selection } = await host();
  state.text = after.trimEnd();
  await run();
  assert.match(state.message, /mode/);
  assert.equal(state.preview, after);
  assert.deepEqual(state.edits, [after]);
  selection.isEmpty = false;
  state.text = "Door";
  await run();
  assert.equal(state.preview, before.replace("Window", "Door"));
  assert.equal(state.edits[1], state.preview);
});
test("reject dismissal, changed revision, conflict, lost trust and stale document", async () => {
  for (const why of [
    "cancel",
    "version",
    "home",
    "conflict",
    "trust",
    "closed",
  ]) {
    const { run, state, draft, doc } = await host();
    state.approved = why !== "cancel";
    state.change = () => {
      if (why === "version") doc.version++;
      if (why === "home") draft.revision = "b";
      if (why === "conflict") draft.conflict = true;
      if (why === "trust") workspace.isTrusted = false;
      if (why === "closed") doc.isClosed = true;
    };
    await run();
    assert.equal(state.preview, after);
    assert.deepEqual(state.edits, [], why);
  }
});
test("remote configuration, invalid drafts and project root changes are preview-only", async () => {
  for (const [scheme, text] of [
    ["spook-config", after],
    ["spook", "invalid: ["],
    ["file", "- alias: New"],
  ]) {
    const { run, state } = await host(scheme);
    state.text = text;
    await run();
    assert.equal(state.preview.trimEnd(), text.trimEnd());
    assert.equal(state.canApply, false);
    assert.deepEqual(state.edits, []);
  }
});
test("clipboard is never read for secret files or untrusted workspaces", async () => {
  const { run, state, doc } = await host();
  workspace.isTrusted = false;
  await run();
  workspace.isTrusted = true;
  doc.uri.path = "/secrets.yaml";
  await run();
  assert.equal(state.reads, 0);
});

test("staging and review preserve CRLF and the final newline around a fenced document", async () => {
  const { stage, consume, state, doc, dispose } = await host();
  try {
    Object.assign(doc, {
      eol: 2,
      getText: () => before.replaceAll("\n", "\r\n"),
    });
    const result = stage({ yaml: "```yaml\n" + after + "```" });
    assert.equal(result.status, "staged");
    await consume();
    assert.equal(state.preview, after.replaceAll("\n", "\r\n"));
    assert.deepEqual(state.edits, [state.preview]);
  } finally {
    dispose();
  }
});

test("staging never reads the clipboard or opens a diff until the user chooses review", async () => {
  const { stage, consume, state, ready } = await host();
  const result = stage({ yaml: after });
  assert.equal(result.status, "staged");
  assert.doesNotMatch(JSON.stringify(result), /Window|restart/);
  assert.equal(state.preview, "");
  assert.deepEqual(state.edits, []);
  const active = window.activeTextEditor;
  window.activeTextEditor = undefined;
  await consume();
  window.activeTextEditor = { ...active };
  await consume();
  assert.deepEqual(ready, [[address]]);
  window.activeTextEditor = active;
  await consume();
  assert.equal(state.preview, after);
  assert.deepEqual(state.edits, [after]);
  assert.deepEqual(ready, [[address], false]);
  await consume();
  assert.deepEqual(state.edits, [after]);
  assert.equal(state.reads, 0);
});
test("staging requires safe YAML, trusted matching editor and a stable selection", async () => {
  const { stage, consume, state, selection, doc } = await host();
  for (const input of [
    { yaml: "" },
    { yaml: "password: abc" },
    { yaml: "Door", target: "selection" },
    { yaml: "Door", target: "other" },
    { yaml: after, uri: "test" },
  ])
    assert.equal(stage(input).status, "unavailable");
  doc.uri.path = "/secrets.yaml";
  assert.equal(stage({ yaml: after }).status, "unavailable");
  doc.uri.path = "/automation.yaml";
  selection.isEmpty = false;
  assert.equal(stage({ yaml: "Door", target: "selection" }).status, "staged");
  window.activeTextEditor.selection = { ...selection, end: 15 };
  await consume();
  assert.equal(state.preview, "");
  window.activeTextEditor.selection = selection;
  stage({ yaml: "Door", target: "selection" });
  await consume();
  assert.equal(state.preview, before.replace("Window", "Door"));
  assert.equal(state.reads, 0);
});
test("dismissal, stale source, editor tool opt-out or disposal never apply a staged edit", async () => {
  for (const why of [
    "cancel",
    "version",
    "home",
    "disabled",
    "trust",
    "dispose",
  ]) {
    const { stage, consume, state, draft, doc, dispose, ready } = await host();
    stage({ yaml: after });
    if (why === "cancel") state.approved = false;
    if (why === "version") doc.version++;
    if (why === "home") draft.revision = "changed";
    if (why === "disabled")
      workspace.getConfiguration = () => ({ get: () => false });
    if (why === "trust") workspace.isTrusted = false;
    if (why === "dispose") dispose();
    await consume();
    assert.equal(state.preview, why === "cancel" ? after : "");
    assert.deepEqual(state.edits, []);
    assert.deepEqual(ready, [[address], false]);
  }
});
test("a stale notification cannot consume a newer proposal", async () => {
  const { stage, consume, state } = await host();
  let accept!: (s: string) => void;
  window.showInformationMessage = () =>
    new Promise<string>((resolve) => {
      accept = resolve;
    });
  stage({ yaml: after });
  const first = accept;
  stage({ yaml: after.replace("restart", "parallel") });
  first("Review");
  await Promise.resolve();
  assert.equal(state.preview, "");
  await consume();
  assert.deepEqual(state.edits, [after.replace("restart", "parallel")]);
});

test("the Review notification opens a diff but never approves it", async () => {
  const { stage, state, ready } = await host();
  state.approved = false;
  window.showInformationMessage = async (_prompt: string, button: string) =>
    button;
  stage({ yaml: after });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(ready, [[address], false]);
  assert.equal(state.preview, after);
  assert.deepEqual(state.edits, []);
});

test("expired proposals are discarded even if the timer was suspended", async (t) => {
  const { stage, state, ready, consume } = await host();
  const now = Date.now();
  const result = stage({ yaml: after });
  assert.ok("expiresInSeconds" in result);
  assert.equal(result.expiresInSeconds, 600);
  t.mock.method(Date, "now", () => now + 601000);
  await consume();
  assert.deepEqual(ready, [[address], false]);
  assert.equal(state.preview, "");
  assert.deepEqual(state.edits, []);
});

test("staging checks the submitted revision before offering the user a review", async () => {
  const { stage, ready, state, dispose } = await host();
  const broken = stage({ yaml: "triggers: [" });
  assert.equal(broken.status, "invalid");
  assert.ok("validation" in broken);
  assert.ok(
    broken.validation?.findings.some((issue) => issue.severity === "error"),
  );
  assert.deepEqual(ready, []);
  const valid = stage({ yaml: after });
  assert.equal(valid.status, "staged");
  assert.ok("validation" in valid);
  assert.equal(valid.validation?.total, 0);
  assert.deepEqual(ready, [[address]]);
  assert.deepEqual(state.edits, []);
  dispose();
});
