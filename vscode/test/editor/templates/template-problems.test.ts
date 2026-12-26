import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";

import type { Diagnostic, ExtensionContext } from "vscode";

import { documentSections } from "../../../src/editor/configuration/sections.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";
import { targetReferences } from "../../../src/editor/targets/target-references.ts";
import { actionIssues } from "../../../src/editor/validation/action-issues.ts";
import { fakeDocument } from "../../document.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { fakeRemote } from "../../home.ts";
import { turns } from "../../wait-for.ts";

const { commands, window, languages, workspace, CodeActionKind, Range } =
  fakeVscode({
    window: {
      onDidChangeTextEditorSelection() {},
      onDidChangeActiveTextEditor() {},
      onDidChangeVisibleTextEditors() {},
      setStatusBarMessage() {},
      showErrorMessage(message) {
        throw new Error(message);
      },
    },
    languages: {
      onDidChangeDiagnostics(fn) {
        this.changed = fn;
      },
      registerCodeActionsProvider(_, provider) {
        this.provider = provider;
      },
    },
    workspace: {
      isTrusted: true,
      onDidOpenTextDocument() {},
      onDidCloseTextDocument(fn) {
        this.closed = fn;
      },
      onDidChangeTextDocument(fn) {
        this.changed = fn;
      },
      onDidSaveTextDocument() {},
      onDidChangeConfiguration() {},
      onDidGrantWorkspaceTrust() {},
    },
  });

const { missingIn } =
  await import("../../../src/editor/targets/ignore/missing.ts");
const { registerTemplateChecks } =
  await import("../../../src/editor/templates/template-problems.ts");

const text = `alias: 👻 On
sequence:
  - wait_template: "{{ is_state('input_boolean.ghost', 'On') }}"
`.replaceAll("\n", "\r\n");
const from = text.lastIndexOf("On");
const to = from + 2;
const finding = {
  from,
  to,
  severity: "warning",
  kind: "unknown_state",
  key: "unknown_state_suggestion",
  placeholders: {
    entity_id: "input_boolean.ghost",
    state: "On",
    suggestion: "on",
  },
};

function fixture(
  issue: unknown = finding,
  yaml = text,
  scheme = "spook",
  auto = false,
) {
  const text = yaml;
  const uri = {
    scheme,
    path: "/ghost.yaml",
    toString: () => scheme + ":/ghost.yaml",
  };
  let linked = true;
  let failure: Error | undefined;
  const sent: string[] = [];
  let typed = text;
  const doc = fakeDocument(() => typed, { uri });
  const draft = { home: "https://one.test", kind: "script" } as Draft;
  const remote = fakeRemote({
    home: draft.home,
    capabilities: ["template.check"],
    async request(type: string, payload: unknown) {
      assert.equal(type, "spook/template/check");
      if (scheme !== "spook") {
        const { text } = payload as { text: string };
        sent.push(text);
        if (failure) throw failure;
        const start = text.lastIndexOf("On");
        return { findings: [{ ...finding, from: start, to: start + 2 }] };
      }
      sent.push((payload as { text: string }).text);
      assert.deepEqual(payload, {
        mode: "yaml",
        text,
        context: { kind: "script" },
      });
      return { findings: Array.isArray(issue) ? issue : [issue] };
    },
  });
  let published: Diagnostic[] = [];
  let local: unknown[] = [];
  languages.getDiagnostics = () => [...published, ...local];
  languages.createDiagnosticCollection = () => ({
    set(target: unknown, items: Diagnostic[]) {
      assert.equal(target, uri);
      published = items;
      languages.changed({ uris: [uri] });
    },
    get: () => published,
    delete() {
      published = [];
    },
    clear() {
      published = [];
    },
  });
  window.activeTextEditor = { document: doc };
  workspace.textDocuments = [doc];
  workspace.getConfiguration = () => ({ get: () => auto });
  window.visibleTextEditors = [window.activeTextEditor];
  const changeHome = registerTemplateChecks(
    { subscriptions: [] } as unknown as ExtensionContext,
    (id) => (id === uri && scheme === "spook" ? draft : undefined),
    async (document) =>
      linked
        ? {
            sections: documentSections(document, "script"),
            current: () => linked,
          }
        : undefined,
  );
  changeHome(remote);
  return {
    doc,
    sent,
    unlink: () => {
      linked = false;
      changeHome.refreshFiles();
    },
    reconnect: () => changeHome({ ...remote }),
    forgetAnswers: changeHome.forgetAnswers,
    fail(error?: Error) {
      failure = error;
    },
    type(text: string) {
      typed = text;
      doc.version++;
      workspace.changed({ document: doc, contentChanges: [{}] });
    },
    close: () => workspace.closed(doc),
    published: () => published,
    reply(next: unknown) {
      issue = next;
    },
    local(items: unknown[]) {
      local = items;
      languages.changed({ uris: [uri] });
    },
    check: () => commands["spook.checkTemplates"](),
    async fixes(diagnostics: object[] = published, cursor = from) {
      return (
        (await languages.provider.provideCodeActions(
          doc,
          new Range(cursor, cursor),
          { diagnostics, triggerKind: 1 },
          { isCancellationRequested: false },
        )) ?? []
      );
    },
  };
}

test("direct and reviewed state fixes share the diagnostic and edit only inside the quotes", async () => {
  const h = fixture();
  await h.check();
  const [diagnostic] = h.published();
  assert.equal(diagnostic.source, "Spook templates");
  assert.equal(diagnostic.code, "template.state");
  assert.equal(missingIn(diagnostic)?.id, "input_boolean.ghost:On");
  assert.deepEqual(diagnostic.range, new Range(from, to));
  const actions = await h.fixes();
  assert.equal(actions.length, 2);
  assert.equal(actions[0].title, "Change “On” to “on”");
  assert.equal(actions[1].title, "Review “On” → “on”…");
  for (const action of actions) {
    assert.equal(action.kind, CodeActionKind.QuickFix);
    assert.deepEqual(action.diagnostics, [diagnostic]);
  }
  const change = { uri: h.doc.uri, range: new Range(from, to), text: "on" };
  assert.deepEqual(actions[0].edit.edits, [{ ...change, metadata: undefined }]);
  assert.deepEqual(actions[1].edit.edits, [
    { ...change, metadata: { label: "On → on", needsConfirmation: true } },
  ]);
});

test("foreign diagnostics and mismatched ranges cannot borrow the state correction", async () => {
  const h = fixture();
  await h.check();
  const [diagnostic] = h.published();
  for (const change of [
    { source: "Other" },
    { code: "template.other" },
    { range: new Range(from - 1, to + 1) },
  ]) {
    assert.deepEqual(await h.fixes([{ ...diagnostic, ...change }]), []);
  }
});

test("same-home reconnection and document edits invalidate published state fixes and pending checks", async () => {
  for (const action of ["reconnect", "edit"]) {
    for (const pending of [false, true]) {
      const h = fixture();
      const request = h.check();
      if (!pending) await request;
      const diagnostics = h.published();
      if (action === "edit") h.doc.version++;
      else h.reconnect();
      await request;
      if (pending) assert.deepEqual(h.published(), []);
      assert.deepEqual(await h.fixes(diagnostics), []);
    }
  }
});

test("server offsets for another occurrence of the same word never edit an alias", async () => {
  const start = text.indexOf("On");
  const h = fixture({ ...finding, from: start, to: start + 2 });
  await h.check();
  assert.equal(h.published().length, 1);
  assert.deepEqual(await h.fixes(h.published(), start), []);
});

test("managed YAML keeps local action and target fixes regardless of provider order and restores cleared warnings", async () => {
  const yaml =
    text +
    "  - action: 'light.turn_onn'\r\n    target:\r\n      entity_id: \"light.gone\"\r\n";
  const [action] = actionIssues(
    [{ kind: "script", text: yaml, start: 0, end: yaml.length }],
    new Set(["light.turn_on"]),
  );
  const [target] = targetReferences(yaml, "script");
  const a = yaml.indexOf("'light.turn_onn'");
  const t = yaml.indexOf("light.gone");
  const issues = [
    finding,
    {
      key: "unknown_action",
      from: a,
      to: a + "'light.turn_onn'".length,
      severity: "warning",
      placeholders: { action: "light.turn_onn" },
    },
    {
      key: "unknown_entity",
      from: t,
      to: t + "light.gone".length,
      severity: "warning",
      placeholders: { entity_id: "light.gone" },
    },
  ];
  const local = [
    {
      source: "Spook",
      code: action.code,
      range: new Range(action.start, action.end),
    },
    {
      source: "Spook",
      code: "target.missing",
      range: new Range(target.start, target.end),
    },
  ];
  for (const first of [true, false]) {
    const h = fixture(issues, yaml);
    if (first) h.local(local);
    await h.check();
    if (!first) {
      assert.equal(h.published().length, 3);
      h.local(local);
    }
    assert.deepEqual(
      h.published().map((item) => item.code),
      ["template.state"],
    );
    assert.equal((await h.fixes()).length, 2);
    h.local([local[0]]);
    assert.equal(h.published().length, 2);
    h.local([
      { ...local[0], source: "Other" },
      { ...local[1], code: "target.disabled" },
      { ...local[0], range: new Range(a, a + 1) },
    ]);
    assert.equal(h.published().length, 3);
    h.local(local);
    h.reconnect();
    h.local([]);
    assert.deepEqual(h.published(), []);
  }
});

test("failed rechecks keep same-version fixes and reconcile local warnings until the next successful reply", async () => {
  const yaml = text + "  - action: light.gone\r\n";
  const start = yaml.indexOf("light.gone");
  const end = start + "light.gone".length;
  const h = fixture(
    [
      finding,
      {
        key: "unknown_action",
        from: start,
        to: end,
        severity: "warning",
        placeholders: { action: "light.gone" },
      },
    ],
    yaml,
  );
  await h.check();
  const previous = h.published();
  assert.equal(previous.length, 2);
  h.reply(null);
  const retry = h.check();
  h.local([
    { source: "Spook", code: "action.unknown", range: new Range(start, end) },
  ]);
  await assert.rejects(retry, /invalid template check result/);
  assert.deepEqual(h.published(), [previous[0]]);
  assert.equal((await h.fixes()).length, 2);
  h.local([]);
  assert.deepEqual(h.published(), previous);
  h.reply([]);
  await h.check();
  h.local([]);
  assert.deepEqual(h.published(), []);
  assert.deepEqual(await h.fixes(previous), []);
});

const linkedYaml = `private:
  sequence:
    - delay: !secret delay
ghost:
  alias: 👻
  sequence:
    - wait_template: "{{ is_state('input_boolean.ghost', 'On') }}"
`.replaceAll("\n", "\r\n");

test("file template checks isolate a script and map fixes back to the original UTF-16 range", async () => {
  for (const scheme of ["file", "spook-config"]) {
    const h = fixture(finding, linkedYaml, scheme);
    await h.check();
    assert.equal(h.sent.length, 1);
    assert.doesNotMatch(h.sent[0], /private|!secret/);
    const at = linkedYaml.lastIndexOf("On");
    const range = new Range(at, at + 2);
    assert.deepEqual(h.published()[0].range, range);
    const actions = await h.fixes(h.published(), at);
    assert.equal(actions.length, 2);
    assert.deepEqual(actions[0].edit.edits, [
      { uri: h.doc.uri, range, text: "on", metadata: undefined },
    ]);
    h.unlink();
    assert.deepEqual(h.published(), []);
    assert.deepEqual(await h.fixes(), []);
  }
});

test("automatic file checks respect the debounce and drop pending work after unlink", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = fixture(finding, linkedYaml, "spook-config", true);
  t.mock.timers.tick(749);
  await setImmediate();
  assert.equal(h.sent.length, 0);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(h.sent.length, 1);
  assert.equal(h.published().length, 1);
  h.reconnect();
  t.mock.timers.tick(750);
  h.unlink();
  await setImmediate();
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.published(), []);
});

test("automatic template checks skip managed drafts containing apparent credentials", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const blocked = fixture(
    finding,
    text + "# password: private\n",
    "spook",
    true,
  );
  t.mock.timers.tick(750);
  await setImmediate();
  assert.deepEqual(blocked.sent, []);
  const safe = fixture(finding, text, "spook", true);
  t.mock.timers.tick(750);
  await setImmediate();
  assert.equal(safe.sent.length, 1);
});

const wait = (name: string, state: string) =>
  `${name}:\n  sequence:\n    - wait_template: "{{ is_state('light.${name}', '${state}') }}"\n`;

// A file with three scripts, that was checked once.
async function checkedFile(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const pieces = ["one", "two", "three"].map((name) => wait(name, "On"));
  const h = fixture(finding, pieces.join(""), "file", true);

  async function pause() {
    t.mock.timers.tick(750);
    await turns();
    return h.sent.splice(0).length;
  }
  assert.equal(await pause(), 3);
  return { h, pieces, pause };
}

test("a pause asks about the script that changed, and marks all of them", async (t) => {
  const { h, pieces, pause } = await checkedFile(t);
  assert.equal(h.published().length, 3);

  // The others moved, and their findings with them.
  pieces[0] = "# Mine\n" + wait("one", "Newer On");
  h.type(pieces.join(""));
  t.mock.timers.tick(750);
  await turns();
  assert.equal(h.sent.length, 1);
  assert.match(h.sent.splice(0)[0], /Newer On/);
  const text = h.doc.getText();
  assert.deepEqual(
    h.published().map(({ range }) => h.doc.offsetAt(range.start)),
    [...text.matchAll(/On/g)].map(({ index }) => index),
  );

  h.type("# Nothing for the home\n" + pieces.join(""));
  assert.equal(await pause(), 0);
  assert.equal(h.published().length, 3);

  // Back to how it was: that answer went with the piece.
  pieces[0] = wait("one", "On");
  h.type(pieces.join(""));
  assert.equal(await pause(), 1);
});

test("answers go with the home, the document, and after a minute", async (t) => {
  const { h, pieces, pause } = await checkedFile(t);
  const text = pieces.join("");
  const again = () => {
    h.type(text);
    return pause();
  };
  assert.equal(await again(), 0);

  // An entity, an action or a reload: what is right can be wrong now.
  h.forgetAnswers();
  assert.equal(await again(), 3);
  assert.equal(await again(), 0);

  h.reconnect();
  assert.equal(await pause(), 3);

  t.mock.timers.tick(60_000);
  assert.equal(await again(), 3);

  h.close();
  assert.equal(await again(), 3);

  // Who asks for a check gets one of now, and typing goes on from there.
  await h.check();
  assert.equal(h.sent.splice(0).length, 3);
  assert.equal(await again(), 0);
});

test("who asks for a check does not get an answer that was on its way", async (t) => {
  const { h, pieces } = await checkedFile(t);
  h.forgetAnswers();
  h.type(pieces.join(""));
  t.mock.timers.tick(750);
  while (!h.sent.length) await Promise.resolve();
  assert.equal(h.sent.splice(0).length, 1);

  await h.check();
  assert.equal(h.sent.length, 3);
  assert.equal(h.published().length, 3);
});

test("pieces with the same text share a question", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const one = wait("one", "On");
  const text = one + one.replace("one:", "two:") + "three: {}\n";
  const h = fixture(finding, text, "file", true);
  t.mock.timers.tick(750);
  await turns();
  assert.equal(h.sent.length, 1);
  assert.equal(h.published().length, 2);
});

test("a check that failed is asked again", async (t) => {
  const { h, pieces, pause } = await checkedFile(t);
  h.forgetAnswers();
  h.fail(new Error("Gone"));
  h.type(pieces.join(""));
  assert.equal(await pause(), 1);

  h.fail();
  h.type(pieces.join(""));
  assert.equal(await pause(), 3);
  assert.equal(h.published().length, 3);
});
