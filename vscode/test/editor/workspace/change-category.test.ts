import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent("export const window={};export const commands={};");
const { window, commands } = await import(stub);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(specifier, context);
  },
});
const { assignCreatedCategory, registerCategoryChange } =
  await import("../../../src/editor/workspace/change-category.ts");
hooks.deregister();

const current = { id: "night", name: "Night" };
const selected = { id: "day", name: "Day" };
const expected = {
  entity_id: "automation.hall",
  key: "42",
  revision: "abc",
  registry_id: "entry",
  current,
};
const ref = { kind: "automation", id: expected.entity_id } as const;
function fixture(options: { uri?: unknown; home?: string } = {}) {
  const calls: unknown[] = [];
  const errors: string[] = [];
  const statuses: string[] = [];
  const confirmations: string[] = [];
  let run!: (source?: unknown) => Promise<void>;
  commands.registerCommand = (name: string, handler: typeof run) => {
    assert.equal(name, "spook.changeCategory");
    run = handler;
  };
  window.activeTextEditor = { document: { uri: {} } };
  window.showQuickPick = (items: unknown[]) => items[0];
  window.showWarningMessage = (
    message: string,
    options: { modal: boolean; detail: string },
    answer: string,
  ) => {
    assert.equal(options.modal, true);
    confirmations.push(message + " " + options.detail);
    return answer;
  };
  window.showErrorMessage = (message: string) => errors.push(message);
  window.showInformationMessage = () => {};
  window.setStatusBarMessage = (message: string) => statuses.push(message);
  const responses = {
    options: { ...expected, categories: [current, selected] } as unknown,
    change: { entity_id: expected.entity_id, category: selected } as unknown,
  };
  const remote = {
    name: "My home",
    home: "https://example.test/ha/",
    client: {
      result: { capabilities: ["editor.change_category"] },
      async request(type: string, fields: unknown) {
        calls.push([type, fields]);
        if (type === "spook/editor/category_options") {
          if (responses.options instanceof Error) throw responses.options;
          return responses.options;
        }
        assert.equal(type, "spook/editor/change_category");
        if (responses.change instanceof Error) throw responses.change;
        return responses.change;
      },
    },
  } as unknown as Remote;
  const draft = {
    home: options.home ?? remote.home,
    key: "42",
    revision: "abc",
    ref,
  } as Draft;
  let active: Remote | undefined = remote;
  const move = registerCategoryChange(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => active,
    (uri) => (!options.uri || uri === options.uri ? draft : undefined),
  );
  return {
    run,
    move,
    file: {
      ref,
      remote,
      traceKey: "42",
      label: "Hall",
      filename: "hall.yaml",
      icon: "",
      fallback: "zap",
    },
    remote,
    draft,
    calls,
    errors,
    statuses,
    confirmations,
    responses,
    disconnect() {
      active = undefined;
    },
  };
}

test("an explicit document takes precedence over the active editor", async () => {
  const uri = {};
  const { run, calls, statuses } = fixture({ uri });
  await run(uri);
  assert.equal(calls.length, 2);
  assert.equal(statuses.length, 1);
});

test("reject dashboards and other homes without falling back to the active editor", async () => {
  const { run, calls, file } = fixture();
  await run({ ...file, ref: { kind: "dashboard", id: "hall" } });
  await run({ ...file, remote: { ...file.remote } });
  assert.deepEqual(calls, []);
  const other = fixture({ home: "https://other.example.test/" });
  await other.run();
  assert.deepEqual(other.calls, []);
});

test("known registry errors keep their message and are never retried", async () => {
  for (const code of [
    "unauthorized",
    "not_editable",
    "negotiation_required",
    "storage_error",
  ]) {
    const { run, responses, calls, errors, statuses } = fixture();
    responses.change = Object.assign(new Error("Rejected " + code), { code });
    await run();
    assert.deepEqual(errors, ["Rejected " + code]);
    assert.equal(calls.length, 2);
    assert.deepEqual(statuses, []);
  }
});

test("a category chosen from the list is not asked about again", async () => {
  const { run, remote, calls, statuses, confirmations } = fixture();
  await run({ ref, remote, traceKey: "42" });
  assert.deepEqual(calls, [
    ["spook/editor/category_options", { entity_id: "automation.hall" }],
    ["spook/editor/change_category", { ...expected, category: selected }],
  ]);
  assert.deepEqual(confirmations, []);
  assert.equal(statuses.length, 1);
});

test("remove a category from the active draft without sending YAML", async () => {
  const { run, calls, responses, confirmations } = fixture();
  window.showQuickPick = (items: unknown[]) => items.at(-1);
  responses.change = { entity_id: expected.entity_id, category: null };
  await run();
  assert.deepEqual(calls.at(-1), [
    "spook/editor/change_category",
    { ...expected, category: null },
  ]);
  assert.deepEqual(confirmations, []);
});

test("no write after cancellation, a home switch, or a stale reference", async () => {
  for (const reason of [
    "cancel",
    "switch",
    "stale",
    "wrong home",
    "different document",
    "no categories",
  ]) {
    const { run, remote, draft, calls, disconnect, responses } = fixture();
    if (reason === "cancel") window.showQuickPick = () => undefined;
    if (reason === "switch")
      window.showQuickPick = (items: unknown[]) => {
        disconnect();
        return items[0];
      };
    if (reason === "stale") draft.revision = "old";
    if (reason === "different document")
      responses.options = {
        ...expected,
        entity_id: "automation.other",
        categories: [current, selected],
      };
    if (reason === "no categories")
      responses.options = { ...expected, current: null, categories: [] };
    await run(
      reason === "wrong home" ? { ref, remote: { ...remote } } : undefined,
    );
    assert.equal(calls.length, reason === "wrong home" ? 0 : 1, reason);
  }
});

test("refresh guidance for rejected, interrupted or malformed changes, without retries", async () => {
  for (const failure of [
    Object.assign(new Error(), { code: "conflict" }),
    new Error("timeout"),
    null,
    { entity_id: "automation.other", category: selected },
  ]) {
    const { run, responses, calls, errors, statuses } = fixture();
    responses.change = failure;
    await run();
    assert.equal(calls.length, 2);
    assert.equal(statuses.length, 0);
    assert.match(errors[0], /Refresh/);
  }
});

test("folder moves skip the picker but still confirm the live assignment and home", async () => {
  for (const destination of [selected, null]) {
    const { move, file, calls, responses, confirmations, statuses } = fixture();
    window.showQuickPick = () => assert.fail("Unexpected picker");
    responses.change = { entity_id: expected.entity_id, category: destination };
    await move(file, destination);
    assert.deepEqual(calls, [
      ["spook/editor/category_options", { entity_id: expected.entity_id }],
      ["spook/editor/change_category", { ...expected, category: destination }],
    ]);
    assert.match(
      confirmations[0],
      /automation.hall on My home.*https:\/\/example.test\/ha\/\n/,
    );
    assert.ok(
      confirmations[0].includes(
        "Night → " + (destination?.name ?? "No category"),
      ),
    );
    assert.equal(statuses.length, 1);
  }
});

test("reject stale or ambiguous folders and skip moves to the existing folder", async () => {
  for (const destination of [
    current,
    null,
    { ...current, name: "Before rename" },
    { id: "gone", name: "Day" },
    selected,
  ]) {
    const { move, file, calls, responses, errors, confirmations } = fixture();
    if (destination === null)
      responses.options = { ...expected, current: null, categories: [] };
    if (destination === selected)
      responses.options = {
        ...expected,
        categories: [current, selected, selected],
      };
    await move(file, destination);
    assert.equal(calls.length, 1);
    assert.equal(confirmations.length, 0);
    if (destination === current || destination === null)
      assert.deepEqual(errors, []);
    else assert.match(errors[0], /Refresh/);
  }
});

test("cancelled moves and stale Explorer files cannot change the registry", async () => {
  const { move, file, calls, confirmations } = fixture();
  window.showWarningMessage = () => undefined;
  await move(file, selected);
  await move({ ...file, traceKey: "old" }, selected);
  await move({ ...file, remote: { ...file.remote } }, selected);
  assert.equal(confirmations.length, 0);
  assert.deepEqual(
    calls.map((call) => (call as string[])[0]),
    ["spook/editor/category_options", "spook/editor/category_options"],
  );
});

test("an empty category picker points to New Folder for the document kind", async () => {
  const { run, responses } = fixture();
  responses.options = { ...expected, current: null, categories: [] };
  let guidance = "";
  window.showInformationMessage = (text: string) => {
    guidance = text;
  };
  await run();
  assert.match(guidance, /Right-click Automations.*New Folder/);
});

const created = {
  key: expected.key,
  revision: expected.revision,
  config: { alias: "Hall" },
  ownership: "managed",
} as const;
const available = {
  ...expected,
  current: null,
  categories: [selected, current],
};

test("first save assigns the exact unassigned registry entry without another prompt", async () => {
  const { remote, responses, calls, confirmations, statuses, errors } =
    fixture();
  responses.options = available;
  assert.ok(
    await assignCreatedCategory(remote, ref, created, selected, () => true),
  );
  assert.deepEqual(calls, [
    ["spook/editor/category_options", { entity_id: ref.id }],
    [
      "spook/editor/change_category",
      { ...expected, current: null, category: selected },
    ],
  ]);
  assert.deepEqual([...confirmations, ...statuses, ...errors], []);
});

test("first save cannot overwrite a category, follow a renamed folder or target a changed document", async () => {
  for (const options of [
    { ...available, current },
    { ...available, key: "different" },
    { ...available, revision: "new" },
    { ...available, entity_id: "automation.other" },
    { ...available, registry_id: "" },
    { ...available, categories: [{ ...selected, name: "Renamed" }] },
    { ...available, categories: [{ ...selected, id: "new" }] },
    { ...available, categories: [selected, selected] },
    new Error("unavailable"),
    null,
  ]) {
    const { remote, responses, calls } = fixture();
    responses.options = options;
    assert.equal(
      await assignCreatedCategory(remote, ref, created, selected, () => true),
      false,
    );
    assert.equal(calls.length, 1);
  }
  const { remote, responses, calls } = fixture();
  responses.options = { ...available, current: selected };
  assert.ok(
    await assignCreatedCategory(remote, ref, created, selected, () => true),
  );
  assert.equal(calls.length, 1);
});

test("first save checks capability and session before reading, writing and reporting success", async () => {
  for (const limit of [0, 1, 2]) {
    const { remote, responses, calls } = fixture();
    responses.options = available;
    assert.equal(
      await assignCreatedCategory(
        remote,
        ref,
        created,
        selected,
        () => calls.length < limit,
      ),
      false,
    );
    assert.equal(calls.length, limit);
  }
  const { remote, calls } = fixture();
  remote.client.result.capabilities = [];
  assert.equal(
    await assignCreatedCategory(remote, ref, created, selected, () => true),
    false,
  );
  assert.deepEqual(calls, []);
});

test("first save never retries a rejected or unconfirmed category assignment", async () => {
  for (const reply of [
    new Error("lost reply"),
    Object.assign(new Error(), { code: "conflict" }),
    null,
    { entity_id: ref.id, category: current },
  ]) {
    const { remote, responses, calls } = fixture();
    responses.options = available;
    responses.change = reply;
    assert.equal(
      await assignCreatedCategory(remote, ref, created, selected, () => true),
      false,
    );
    assert.equal(calls.length, 2);
  }
});

test("a category with a joined emoji does not block changing categories", async () => {
  const f = fixture();
  const cook = { id: "cook", name: "\u{1f9d1}\u200d\u{1f373} Cook\u202e" };
  f.responses.options = { ...expected, categories: [current, cook] };
  f.responses.change = { entity_id: expected.entity_id, category: cook };
  await f.move(f.file, cook);
  assert.deepEqual(f.errors, []);
  assert.equal(f.calls.length, 2);
  // Formatting characters could disguise what is confirmed.
  assert.doesNotMatch(f.confirmations[0], /\p{Cf}/u);
  assert.match(f.confirmations[0], /Night → .* Cook/);
});

test("the cleaned name of the home view still finds the saved folder", async () => {
  const cook = { id: "cook", name: "\u{1f9d1}‍\u{1f373} Cook" };
  const shown = { id: "cook", name: "\u{1f9d1}\u{1f373} Cook" };
  const { remote, responses, calls } = fixture();
  responses.options = { ...available, categories: [cook] };
  responses.change = { entity_id: ref.id, category: cook };
  assert.ok(
    await assignCreatedCategory(remote, ref, created, shown, () => true),
  );
  assert.equal(calls.length, 2);

  responses.options = { ...available, categories: [{ ...cook, name: "Chef" }] };
  assert.equal(
    await assignCreatedCategory(remote, ref, created, shown, () => true),
    false,
  );
});

test("a drop that is cancelled, or outlived its connection, changes nothing", async () => {
  for (const reason of ["cancel", "switch"]) {
    const { move, file, calls, disconnect } = fixture();
    window.showWarningMessage = () => {
      if (reason === "cancel") return;
      disconnect();
      return "Change Category";
    };
    await move(file, selected);
    assert.equal(calls.length, 1, reason);
  }
});
