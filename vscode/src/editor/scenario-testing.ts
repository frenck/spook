import {
  Location,
  Range,
  TestMessage,
  TestRunProfileKind,
  tests,
  workspace,
  type ExtensionContext,
  type Event,
  type TestItem,
  type TestRun,
  type TestRunRequest,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Remote } from "../connection/session.ts";
import { parseDraft, type Draft } from "./draft.ts";
import {
  listScenarios,
  runScenario,
  type ScenarioDomain,
} from "./scenarios.ts";
import { traceRanges } from "./trace-paths.ts";

function message(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Could not check the scenario.";
}

function report(
  run: TestRun,
  item: TestItem,
  doc: TextDocument,
  domain: ScenarioDomain,
  result: Awaited<ReturnType<typeof runScenario>>,
) {
  const detail = new TestMessage(result.message);
  const span =
    result.path &&
    traceRanges(doc.getText(), domain, [result.path]).get(result.path);
  if (span)
    detail.location = new Location(
      doc.uri,
      new Range(doc.positionAt(span.start), doc.positionAt(span.end)),
    );
  const prefix = result.status === "inconclusive" ? "Inconclusive · " : "";
  run.appendOutput(prefix + result.message + "\r\n", detail.location, item);
  switch (result.status) {
    case "passed":
      run.passed(item);
      break;
    case "failed":
      run.failed(item, detail);
      break;
    case "inconclusive":
      run.skipped(item);
      break;
    case "error":
      run.errored(item, detail);
      break;
  }
}

function selectedTests(group: TestItem, request: TestRunRequest) {
  if (request.exclude?.includes(group)) return [];
  const all = !request.include || request.include.includes(group);
  return [...group.children]
    .map(([, item]) => item)
    .filter(
      (item) =>
        !request.exclude?.includes(item) &&
        (all || request.include?.includes(item)),
    );
}

export function registerScenarioTesting(
  context: ExtensionContext,
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
  onDidAttach: Event<Uri>,
) {
  const controller = tests.createTestController(
    "spook.scenarios",
    "Spook scenarios",
  );
  const pending = new Map<TextDocument, symbol>();
  const revisions = new WeakMap<TestItem, string>();

  async function discover(doc: TextDocument) {
    if (doc.uri.scheme !== "spook" || doc.isClosed) return;
    const remote = current();
    const draft = lookup(doc.uri);
    if (
      !remote?.client.result.capabilities.includes("dry.scenarios") ||
      !draft ||
      draft.home !== remote.home ||
      draft.kind === "dashboard"
    )
      return;

    const request = Symbol();
    pending.set(doc, request);
    const group = controller.createTestItem(
      doc.uri.authority,
      draft.ref.id,
      doc.uri,
    );
    try {
      const scenarios = await listScenarios(remote, draft.kind, draft.key);
      for (const scenario of scenarios) {
        const item = controller.createTestItem(
          scenario.id,
          scenario.name,
          doc.uri,
        );
        revisions.set(item, scenario.revision);
        group.children.add(item);
      }
    } catch (error) {
      group.error = message(error);
    }
    if (pending.get(doc) !== request || current() !== remote || doc.isClosed)
      return;
    pending.delete(doc);
    if (group.children.size || group.error) controller.items.add(group);
    else controller.items.delete(group.id);
  }

  async function refresh() {
    pending.clear();
    controller.items.replace([]);
    await Promise.all(workspace.textDocuments.map(discover));
  }

  async function checkDocument(
    remote: Remote,
    doc: TextDocument,
    group: TestItem,
    selected: TestItem[],
    run: TestRun,
    cancelled: () => boolean,
  ) {
    const draft = lookup(doc.uri);
    if (!draft || draft.kind === "dashboard" || draft.home !== remote.home)
      return;
    const domain = draft.kind;
    const version = doc.version;
    const stale = () =>
      doc.isClosed ||
      doc.version !== version ||
      remote !== current() ||
      controller.items.get(group.id) !== group;
    if (cancelled() || stale()) return;
    // Re-read revisions so another editor's changes cannot silently change a check.
    const text = doc.getText();
    const inputs = (async () => ({
      config: parseDraft(text, domain),
      scenarios: await listScenarios(remote, domain, draft.key),
    }))();
    for (const item of selected) {
      if (cancelled()) break;
      run.started(item);
      try {
        const { config, scenarios } = await inputs;
        if (cancelled() || stale()) {
          run.skipped(item);
          continue;
        }
        const scenario = scenarios.find(({ id }) => id === item.id);
        if (!scenario || scenario.revision !== revisions.get(item))
          throw new Error(
            "This scenario changed. Refresh Test Explorer and try again.",
          );
        const result = await runScenario(
          remote,
          domain,
          draft.ref.id,
          config,
          scenario,
        );
        if (cancelled() || stale()) {
          run.skipped(item);
          continue;
        }
        report(run, item, doc, domain, result);
      } catch (error) {
        if (cancelled() || stale()) run.skipped(item);
        else run.errored(item, new TestMessage(message(error)));
      }
    }
  }

  controller.refreshHandler = refresh;
  controller.createRunProfile(
    "Check against open YAML",
    TestRunProfileKind.Run,
    async (request, token) => {
      const remote = current();
      if (!remote?.client.result.capabilities.includes("dry.scenarios")) return;
      const run = controller.createTestRun(request, "Spook scenarios", false);
      const cancelled = () =>
        token.isCancellationRequested || run.token.isCancellationRequested;
      try {
        run.appendOutput(
          "Dry run against open YAML. Unspecified states and attributes can come from the connected home.\r\n",
        );
        for (const doc of workspace.textDocuments) {
          if (doc.uri.scheme !== "spook") continue;
          const group = controller.items.get(doc.uri.authority);
          if (!group) continue;
          const selected = selectedTests(group, request);
          if (!selected.length) continue;
          await checkDocument(remote, doc, group, selected, run, cancelled);
          if (cancelled() || remote !== current()) break;
        }
      } finally {
        run.end();
      }
    },
    true,
  );

  context.subscriptions.push(
    controller,
    workspace.onDidOpenTextDocument(discover),
    // A restored tab can open before the user reconnects and attaches its draft.
    onDidAttach((uri) => {
      const doc = workspace.textDocuments.find(
        (open) => open.uri.toString() === uri.toString(),
      );
      if (doc) void discover(doc);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme !== "spook") return;
      pending.delete(doc);
      controller.items.delete(doc.uri.authority);
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (document.uri.scheme !== "spook" || !contentChanges.length) return;
      const group = controller.items.get(document.uri.authority);
      if (group) controller.invalidateTestResults(group);
    }),
    { dispose: () => pending.clear() },
  );
  void refresh();
  return () => void refresh();
}
