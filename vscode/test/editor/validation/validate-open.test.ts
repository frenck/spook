import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { fakeRemote } from "../../home.ts";
import { linkedName, messageLink } from "../../message-link.ts";

const { commands, window, workspace, TabInputText } = fakeVscode();

const { registerValidateOpen } =
  await import("../../../src/editor/validation/validate-open.ts");

function fixture() {
  const docs = ["one", "two"].map((home) => ({
    uri: { toString: () => "spook://" + home },
    version: 1,
    // A draft that was kept after its item went goes by the name of that item.
    draft: { home, ref: { id: linkedName } } as Draft,
  }));
  workspace.textDocuments = docs;
  window.tabGroups = {
    all: [{ tabs: docs.map(({ uri }) => ({ input: new TabInputText(uri) })) }],
  };
  const summaries: string[] = [];
  window.setStatusBarMessage = window.showWarningMessage = (message: string) =>
    summaries.push(message);
  window.withProgress = (
    _options: unknown,
    task: (...given: object[]) => unknown,
  ) =>
    task(
      { report: ({ message }: { message: string }) => reports.push(message) },
      { isCancellationRequested: false },
    );
  const reports: string[] = [];
  function connect(home: string) {
    remote = fakeRemote({
      home,
      name: home,
      capabilities: ["editor.validate"],
    });
  }
  let remote: Remote;
  connect("one");
  const checks: {
    home: string;
    cancelled: () => boolean;
    finish: () => void;
    fail: () => void;
  }[] = [];
  registerValidateOpen(
    () => remote,
    (uri) => docs.find((doc) => doc.uri.toString() === uri.toString())?.draft,
    (_, draft, { cancelled }) =>
      new Promise((resolve, reject) => {
        checks.push({
          home: draft.home,
          cancelled,
          finish: () => resolve({ count: 0, truncated: false }),
          fail: () => reject(new Error("Unavailable")),
        });
      }),
  );
  return {
    run: () => commands["spook.validateOpen"](),
    checks,
    summaries,
    reports,
    connect,
  };
}

test("ignore duplicate requests during a batch and allow retry after a failed check", async () => {
  const { run, checks, summaries, reports } = fixture();
  const first = run();
  await run();
  assert.equal(checks.length, 1);
  assert.equal(checks[0].cancelled(), false);
  checks[0].fail();
  await first;
  assert.match(summaries[0], /0 of 1 drafts checked/);
  assert.match(reports[0], /^Lamp/);
  assert.doesNotMatch(reports[0], messageLink);
  const retry = run();
  checks[1].finish();
  await retry;
  assert.match(summaries[1], /1 of 1 drafts checked/);
});

test("a rejected progress notification releases the batch guard", async () => {
  const { run, checks } = fixture();
  const progress = window.withProgress;
  window.withProgress = async () => {
    throw new Error("Progress unavailable");
  };
  await assert.rejects(run(), /Progress unavailable/);
  window.withProgress = progress;
  const retry = run();
  checks[0].finish();
  await retry;
});

for (const home of ["one", "two"]) {
  test(`a new connection to ${home} can validate while the old batch finishes`, async () => {
    const { run, checks, summaries, connect } = fixture();
    const first = run();
    connect(home);
    const second = run();
    assert.deepEqual(
      checks.map((check) => check.home),
      ["one", home],
    );
    assert.ok(checks[0].cancelled());
    checks[0].finish();
    await first;
    assert.deepEqual(summaries, []);
    await run();
    assert.equal(checks.length, 2);
    checks[1].finish();
    await second;
    assert.equal(summaries.length, 1);
  });
}

test("one question for every draft that needs something installed", async () => {
  for (const answer of ["Check Anyway", undefined]) {
    const docs = ["hall", "attic", "porch"].map((id) => ({
      uri: { toString: () => "spook://" + id },
      version: 1,
      draft: { home: "one", ref: { id: "script." + id } } as Draft,
    }));
    workspace.textDocuments = docs;
    window.tabGroups = {
      all: [
        { tabs: docs.map(({ uri }) => ({ input: new TabInputText(uri) })) },
      ],
    };
    window.withProgress = (
      _options: unknown,
      task: (...given: object[]) => unknown,
    ) => task({ report() {} }, { isCancellationRequested: false });
    const said: string[] = [];
    window.setStatusBarMessage = (message: string) => said.push(message);
    const asked: string[] = [];
    window.showWarningMessage = async (
      title: string,
      options?: { detail: string },
    ) => {
      asked.push(title + "\n" + options?.detail);
      return answer;
    };

    const remote = fakeRemote({
      home: "one",
      capabilities: ["editor.validate"],
    });
    const needs: Record<string, { domain: string; name: string }[]> = {
      "script.hall": [{ domain: "hue", name: "Philips Hue" }],
      "script.porch": [
        { domain: "hue", name: "Philips Hue" },
        { domain: "zha", name: "Zigbee" },
      ],
    };
    const checks: [string, string[] | undefined][] = [];
    registerValidateOpen(
      () => remote,
      (uri) => docs.find((doc) => doc.uri === uri)?.draft,
      async (_, draft, { approved }) => {
        checks.push([draft.ref.id, approved]);
        const needed = needs[draft.ref.id];
        return needed && !approved
          ? { needed }
          : { count: 0, truncated: false };
      },
    );
    await commands["spook.validateOpen"]();

    assert.deepEqual(asked, [
      `Let Home Assistant set up what these drafts need?
Checking this can make Home Assistant set up or install something for Philips Hue and Zigbee.

script.hall: Philips Hue
script.porch: Philips Hue and Zigbee`,
    ]);
    assert.deepEqual(checks, [
      ["script.hall", undefined],
      ["script.attic", undefined],
      ["script.porch", undefined],
      ...(answer
        ? [
            ["script.hall", ["hue"]],
            ["script.porch", ["hue", "zha"]],
          ]
        : []),
    ]);
    assert.match(
      said[0],
      answer ? /^3 of 3 drafts checked/ : /^1 of 3 drafts checked/,
    );
  }
});
