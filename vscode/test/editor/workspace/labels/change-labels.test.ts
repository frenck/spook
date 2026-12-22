import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, QuickPickItem } from "vscode";
import type { Remote } from "../../../../src/connection/session.ts";
import type { Draft } from "../../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent("export const window={}, commands={};");
const { window, commands } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { registerLabelChange } =
  await import("../../../../src/editor/workspace/labels/change-labels.ts");
hooks.deregister();

const day = { id: "day", name: "Daytime" };
const night = { id: "night", name: "Night" };
const hall = { id: "hall", name: "Hallway" };
const expected = {
  entity_id: "script.welcome",
  key: "welcome",
  registry_id: "entry",
  revision: "abc",
  current: [night, hall],
};
const ref = { kind: "script", id: expected.entity_id };

function fixture() {
  let run!: (source?: unknown) => Promise<void>;
  commands.registerCommand = (id: string, handler: typeof run) => {
    assert.equal(id, "spook.changeLabels");
    run = handler;
  };
  const calls: unknown[] = [],
    errors: string[] = [],
    statuses: string[] = [],
    confirmations: string[] = [];
  const responses = {
    options: { ...expected, labels: [night, hall, day] } as unknown,
    change: { entity_id: ref.id, labels: [hall, day] } as unknown,
  };
  const remote = {
    name: "My home",
    home: "https://example.test/ha/",
    client: {
      result: { capabilities: ["editor.change_labels"] },
      async request(type: string, fields: unknown) {
        calls.push([type, fields]);
        if (type === "spook/editor/label_options") return responses.options;
        assert.equal(type, "spook/editor/change_labels");
        if (responses.change instanceof Error) throw responses.change;
        return responses.change;
      },
    },
  } as unknown as Remote;
  const draft = {
    ref,
    home: remote.home,
    key: expected.key,
    revision: expected.revision,
  } as Draft;
  let active: Remote | undefined = remote;
  window.activeTextEditor = { document: { uri: {} } };
  window.showInformationMessage = () => {};
  window.showErrorMessage = (message: string) => errors.push(message);
  window.setStatusBarMessage = (message: string) => statuses.push(message);
  window.showQuickPick = (
    items: QuickPickItem[],
    options: { canPickMany: boolean },
  ) => {
    assert.equal(options.canPickMany, true);
    assert.deepEqual(
      items.map((i) => [i.label, i.picked]),
      [
        ["Daytime", false],
        ["Hallway", true],
        ["Night", true],
      ],
    );
    return items.slice(0, 2);
  };
  window.showWarningMessage = (
    message: string,
    options: { modal: boolean; detail: string },
    confirm: string,
  ) => {
    assert.equal(options.modal, true);
    confirmations.push(message + "\n" + options.detail);
    return confirm;
  };
  registerLabelChange(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => active,
    () => draft,
  );
  return {
    run,
    remote,
    draft,
    calls,
    responses,
    errors,
    statuses,
    confirmations,
    disconnect() {
      active = undefined;
    },
  };
}

test("Explorer preselects current labels and confirms only additions and removals", async () => {
  const { run, remote, calls, confirmations, statuses } = fixture();
  await run({ ref, remote, traceKey: expected.key });
  assert.deepEqual(calls, [
    ["spook/editor/label_options", { entity_id: ref.id }],
    ["spook/editor/change_labels", { ...expected, labels: [day, hall] }],
  ]);
  assert.deepEqual(confirmations, [
    "Change labels for script.welcome on My home?\nhttps://example.test/ha/\nAdd Daytime (day)\nRemove Night (night)",
  ]);
  assert.equal(statuses.length, 1);
});

test("clearing all labels is different from cancelling a selection", async () => {
  const { run, responses, calls, statuses } = fixture();
  window.showQuickPick = () => [];
  responses.change = { entity_id: ref.id, labels: [] };
  await run();
  assert.deepEqual(calls.at(-1), [
    "spook/editor/change_labels",
    { ...expected, labels: [] },
  ]);
  assert.equal(statuses.length, 1);
});

test("cancelled or unchanged selections and ambiguous options never prompt or write", async () => {
  for (const reason of [
    "cancel",
    "same",
    "unknown",
    "duplicate",
    "changed name",
    "empty",
    "wrong document",
    "stale",
  ]) {
    const { run, calls, confirmations, responses, draft } = fixture();
    if (reason === "cancel") window.showQuickPick = () => undefined;
    if (reason === "same")
      window.showQuickPick = (items: QuickPickItem[]) =>
        items.filter((i) => i.picked);
    if (reason === "unknown")
      responses.options = { ...expected, labels: [day] };
    if (reason === "duplicate")
      responses.options = { ...expected, labels: [day, hall, night, night] };
    if (reason === "changed name")
      responses.options = {
        ...expected,
        labels: [day, hall, { ...night, name: "Different" }],
      };
    if (reason === "empty")
      responses.options = { ...expected, current: [], labels: [] };
    if (reason === "wrong document")
      responses.options = {
        ...expected,
        entity_id: "script.other",
        labels: [day, hall, night],
      };
    if (reason === "stale") draft.revision = "old";
    await run();
    assert.equal(calls.length, 1, reason);
    assert.deepEqual(confirmations, [], reason);
  }
});

test("no change after a switch, save or cancellation during confirmation", async () => {
  for (const reason of ["switch", "save", "cancel"]) {
    const { run, draft, calls, disconnect } = fixture();
    window.showWarningMessage = () => {
      if (reason === "switch") disconnect();
      if (reason === "save") draft.revision = "new";
      return reason === "cancel" ? undefined : "Change Labels";
    };
    await run();
    assert.equal(calls.length, 1, reason);
  }
});

test("reject another home's Explorer node and unsupported connections locally", async () => {
  const { run, remote, calls, disconnect } = fixture();
  await run({ ref, remote: { ...remote } });
  await run({ ref: { kind: "dashboard", id: "home" }, remote });
  remote.client.result.capabilities.length = 0;
  await run();
  disconnect();
  await run();
  assert.deepEqual(calls, []);
});

test("no success or retry on conflict, interrupted write or unexpected assignment", async () => {
  for (const failure of [
    Object.assign(new Error(), { code: "conflict" }),
    new Error("offline"),
    { entity_id: ref.id, labels: [day, day] },
    { entity_id: ref.id, labels: [day] },
    { entity_id: "script.other", labels: [day, hall] },
  ]) {
    const { run, responses, errors, statuses, calls } = fixture();
    responses.change = failure;
    await run();
    assert.equal(calls.length, 2);
    assert.match(errors[0], /Refresh/);
    assert.deepEqual(statuses, []);
  }
});

test("a label with a joined emoji does not block changing labels", async () => {
  const f = fixture();
  const cook = { id: "cook", name: "\u{1f9d1}\u200d\u{1f373} Cook\u202e" };
  f.responses.options = { ...expected, labels: [night, hall, cook] };
  f.responses.change = { entity_id: ref.id, labels: [night, hall, cook] };
  window.showQuickPick = (items: QuickPickItem[]) => items;
  await f.run();
  assert.deepEqual(f.errors, []);
  assert.equal(f.calls.length, 2);
  // Formatting characters could disguise what is confirmed.
  assert.doesNotMatch(f.confirmations[0], /\p{Cf}/u);
  assert.match(f.confirmations[0], /Cook \(cook\)/);
});
