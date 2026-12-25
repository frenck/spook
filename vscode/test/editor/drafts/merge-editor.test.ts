import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext, TextDocument, Uri } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";
import { Draft, type EditorAPI } from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
export const commands={}, window={}, workspace={};
export class Uri{}
export class TabInputTextDiff{}
export class Range{}
export class WorkspaceEdit{replace(uri,range,text){this.text=text}}
`);
const { commands, window, workspace } = await import(stub);
const hooks = registerHooks({
  resolve(id, context, next) {
    return id === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(id, context);
  },
});
const { registerMerge } =
  await import("../../../src/editor/drafts/merge-editor.ts");
hooks.deregister();

type Config = { [key: string]: unknown };

function fixture(
  base?: string,
  text = "alias: Draft\n",
  config: Config = { alias: "Saved" },
) {
  const home = "https://one.example/";
  let remote = { home } as Remote;
  const draft = new Draft(
    home,
    { kind: "script", id: "script.one" },
    { key: "one", snapshot: { revision: "old", text, base } },
  );
  let attached: Draft | undefined = draft;
  const calls: string[] = [];
  const published: { text: string; revision: string; busy: boolean }[] = [];
  const confirmed: string[] = [];
  const uri = { scheme: "spook-merge", toString: () => "review" };
  const doc = {
    uri: { scheme: "spook", toString: () => "draft", with: () => uri },
    version: 1,
    isClosed: false,
    positionAt: (offset: number) => offset,
    getText: () => text,
  };
  const api = {
    async open() {
      calls.push("read");
      return {
        key: "one",
        config,
        revision: "new",
        ownership: "managed" as const,
      };
    },
    async save() {
      return assert.fail("Merge must not publish");
    },
    async choose() {
      return undefined;
    },
  } satisfies EditorAPI;
  commands.registerCommand = (name: string, run: unknown) => {
    commands[name] = run;
  };
  commands.executeCommand = async () => {
    calls.push("diff");
  };
  window.activeTextEditor = { document: doc };
  window.tabGroups = { all: [] };
  window.showQuickPick = async (items: unknown[]) => {
    calls.push("prompt");
    return items[1];
  };
  window.showTextDocument = async () => {
    calls.push("show");
  };
  const messages: string[] = [];
  window.showErrorMessage = (message: string) => {
    calls.push("error");
    messages.push(message);
  };
  window.showWarningMessage = window.showInformationMessage = async (
    message: string,
  ) => {
    calls.push("message");
    messages.push(message);
  };
  window.setStatusBarMessage = () => {
    calls.push("status");
  };
  workspace.applyEdit = async (edit: { text: string }) => {
    calls.push("edit");
    text = edit.text;
    doc.version++;
    return true;
  };
  workspace.onDidCloseTextDocument = (close: unknown) => {
    workspace.close = close;
  };
  workspace.registerTextDocumentContentProvider = (
    _: string,
    provider: unknown,
  ) => {
    workspace.provider = provider;
  };
  const merge = registerMerge(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      api,
      current: () => remote,
      lookup: () => attached,
      comparison: () => ({}) as Uri,
      async persist() {
        calls.push("persist");
      },
      stopInspection() {
        calls.push("changed");
      },
      async confirm(_draft, text) {
        confirmed.push(text);
        return !window.declines;
      },
      async save(_doc, { revision, busy }, text) {
        calls.push("save");
        published.push({ text, revision, busy });
      },
    },
  );
  return {
    resolve: () => merge.resolve(doc as unknown as TextDocument, draft),
    combine: () => merge.combine(doc as unknown as TextDocument, draft),
    apply: () => commands["spook.applyMerge"](uri),
    save: () => commands["spook.saveMerge"](uri),
    close: () => workspace.close({ uri }),
    preview: () => workspace.provider.provideTextDocumentContent(uri),
    reconnect: () => {
      remote = { home } as Remote;
    },
    detach: () => {
      attached = undefined;
    },
    doc,
    draft,
    calls,
    messages,
    published,
    confirmed,
    text: () => text,
    api,
  };
}

const both = {
  base: "alias: Hall\nmode: single\nsequence:\n  - delay: 1\n",
  draft: "alias: Hallway # mine\nmode: single\nsequence:\n  - delay: 1\n",
  saved: { alias: "Hall", mode: "single", sequence: [{ delay: 2 }] },
  result: "alias: Hallway # mine\nmode: single\nsequence:\n  - delay: 2\n",
};
const changedBoth = () => fixture(both.base, both.draft, both.saved);

test("different changes on both sides are shown together, without a question", async () => {
  const f = changedBoth();
  assert.equal(await f.combine(), true);
  assert.deepEqual(f.calls, ["read", "show", "diff", "message"]);
  assert.equal(f.preview(), both.result);
  assert.match(f.messages[0], /nothing was saved yet.*Save Both Changes/);
  // Closing it changes nothing.
  f.close();
  assert.equal(f.text(), both.draft);
  assert.equal(f.draft.revision, "old");
  assert.deepEqual(f.published, []);
});

test("Save Both Changes puts the reviewed text in the draft and saves that", async () => {
  const f = changedBoth();
  await f.combine();
  await f.save();
  assert.deepEqual(f.published, [
    { text: both.result, revision: "new", busy: true },
  ]);
  // What gets lost is asked about what somebody wrote, not about the result.
  assert.deepEqual(f.confirmed, [both.draft]);
  assert.equal(f.text(), both.result);
  assert.equal(f.draft.busy, false);
  assert.equal(f.preview(), undefined);
});

test("Apply to Draft does not save, and keeps the rest of the edits a draft", async () => {
  const f = changedBoth();
  await f.combine();
  await f.apply();
  assert.deepEqual(f.published, []);
  assert.deepEqual(f.confirmed, []);
  assert.equal(f.text(), both.result);
  assert.equal(f.draft.revision, "new");
  assert.equal(f.draft.snapshot?.text, both.result);
});

test("saying no to what gets lost changes nothing and keeps the review", async () => {
  const f = changedBoth();
  await f.combine();
  const calls = f.calls.length;
  window.declines = true;
  await f.save();
  window.declines = false;
  assert.deepEqual(f.calls.slice(calls), []);
  assert.equal(f.preview(), both.result);
  assert.equal(f.text(), both.draft);
});

test("a home that changed once more is shown again, and nothing is saved", async () => {
  const f = changedBoth();
  await f.combine();
  const open = f.api.open;
  f.api.open = async () => ({
    ...(await open()),
    revision: "newer",
    config: { ...both.saved, mode: "restart" },
  });
  await f.save();
  assert.deepEqual(f.published, []);
  assert.equal(f.text(), both.draft);
  assert.equal(f.draft.revision, "old");
  assert.match(f.messages.at(-1)!, /changed again, so nothing was saved/);
  assert.equal(
    f.preview(),
    both.result.replace("mode: single", "mode: restart"),
  );

  await f.save();
  assert.deepEqual(
    f.published.map(({ revision }) => revision),
    ["newer"],
  );
});

test("a save leaves the questions to somebody who changed the same thing", async () => {
  const f = fixture(both.base, both.draft, { ...both.saved, alias: "Attic" });
  assert.equal(await f.combine(), false);
  assert.deepEqual(f.calls, ["read"]);
  window.showQuickPick = async (items: unknown[]) => items[0];
  await f.resolve();
  assert.equal(f.preview(), both.result);
  await f.save();
  assert.equal(f.published[0].text, both.result);
});

test("combining needs the version from before, and does not take over another tab", async () => {
  const unknown = fixture(undefined, both.draft, both.saved);
  assert.equal(await unknown.combine(), false);
  const elsewhere = changedBoth();
  window.activeTextEditor = { document: {} };
  assert.equal(await elsewhere.combine(), false);
  assert.deepEqual([...unknown.calls, ...elsewhere.calls], []);
});

test("the same edits on both sides leave nothing to review or save", async () => {
  for (const action of ["combine", "resolve"] as const) {
    const f = fixture(both.base, both.draft, {
      alias: "Hallway",
      mode: "single",
      sequence: [{ delay: 1 }],
    });
    await f[action]();
    assert.equal(f.draft.snapshot, undefined);
    assert.equal(f.draft.revision, "new");
    assert.equal(f.text(), both.draft);
    assert.ok(f.calls.includes("persist") && !f.calls.includes("diff"));
  }
});

test("a result that the home has already is not written", async () => {
  const f = fixture(both.base, both.draft, {
    ...both.saved,
    alias: "Hallway",
  });
  await f.combine();
  await f.save();
  assert.deepEqual(f.published, []);
  assert.equal(f.draft.snapshot, undefined);
  assert.equal(f.draft.revision, "new");
});

test("a review from before a window reload says that it is over", async () => {
  const f = changedBoth();
  await f.save();
  assert.match(f.messages[0], /Resolve changes again/);
});

test("a stale read cannot enter a merge proposal or announce no changes", async () => {
  for (const revision of ["old", "new"]) {
    const f = fixture();
    const open = f.api.open;
    f.api.open = async () => {
      f.reconnect();
      return { ...(await open()), revision };
    };
    await assert.rejects(f.resolve(), /changed/);
    assert.deepEqual(f.calls, ["read"]);
  }
});

test("cancel stale compare choices with or without a base revision", async () => {
  for (const base of [undefined, "alias: Base\n"]) {
    const f = fixture(base);
    window.showQuickPick = async () => {
      f.doc.version++;
      return { id: "compare" };
    };
    await assert.rejects(f.resolve(), /changed/);
    assert.deepEqual(f.calls, ["read"]);
  }
});

test("reject a detached draft before a diff and remove a review that becomes stale while opening", async () => {
  for (const during of ["show", "diff"]) {
    const f = fixture();
    if (during === "show") window.showTextDocument = () => f.detach();
    else
      commands.executeCommand = () => {
        f.draft.revision = "changed";
      };
    await assert.rejects(f.resolve(), /changed/);
    assert.equal(f.preview(), undefined);
    await f.apply();
    assert.ok(!f.calls.includes("edit"));
  }
});

test("recheck the review and editor after applyEdit and before rebasing", async () => {
  for (const stale of [
    "connection",
    "draft",
    "closed",
    "revision",
    "version",
    "ref",
    "review",
    "replaced",
    "inaccessible",
    "none",
  ]) {
    const f = fixture();
    await f.resolve();
    assert.equal(f.preview(), "alias: Saved\n");
    const apply = workspace.applyEdit;
    workspace.applyEdit = async (edit: unknown) => {
      await apply(edit);
      if (stale === "connection") f.reconnect();
      if (stale === "draft") f.detach();
      if (stale === "closed") f.doc.isClosed = true;
      if (stale === "revision") f.draft.revision = "another";
      if (stale === "version") f.doc.version++;
      if (stale === "ref")
        f.draft.ref = { kind: "script", id: "script.replaced" };
      if (stale === "review") f.close();
      if (stale === "replaced" || stale === "inaccessible")
        f.draft.markUnavailable(stale);
      return true;
    };
    await f.apply();
    assert.equal(f.draft.busy, false);
    assert.equal(f.calls.filter((call) => call === "read").length, 2);
    assert.ok(f.calls.includes("edit"));
    if (stale === "none") {
      assert.equal(f.draft.revision, "new");
      assert.equal(f.draft.text, "alias: Saved\n");
      assert.equal(f.preview(), undefined);
      assert.ok(f.calls.includes("persist"));
    } else {
      assert.equal(
        f.draft.revision,
        stale === "revision" ? "another" : "old",
        stale,
      );
      if (stale === "replaced" || stale === "inaccessible")
        assert.equal(f.draft.accessIssue, stale);
      assert.equal(f.draft.text, "alias: Draft\n");
      assert.ok(!f.calls.includes("persist") && !f.calls.includes("changed"));
    }
  }
});

test("reject a newer saved revision before applying the proposed text", async () => {
  const f = fixture();
  await f.resolve();
  const open = f.api.open;
  f.api.open = async () => ({ ...(await open()), revision: "another" });
  await f.apply();
  assert.ok(f.calls.includes("message"));
  assert.ok(!f.calls.includes("edit"));
  assert.equal(f.draft.revision, "old");
});

test("do not serve a proposed document after a reconnect", async () => {
  const f = fixture();
  await f.resolve();
  f.reconnect();
  assert.equal(f.preview(), undefined);
  await f.apply();
  assert.equal(f.calls.filter((call) => call === "read").length, 1);
  assert.equal(f.draft.revision, "old");
});

test("an inaccessible draft invalidates a pending review even at the same revision", async () => {
  const f = fixture();
  await f.resolve();
  assert.equal(f.preview(), "alias: Saved\n");
  f.draft.markUnavailable("inaccessible");
  assert.equal(f.preview(), undefined);
  await f.apply();
  assert.deepEqual(f.calls, ["read", "prompt", "show", "diff", "error"]);
  f.draft.accessIssue = undefined;
  assert.equal(f.preview(), undefined);
});

test("identical translations preserve the selected merge source with and without a base", async () => {
  const { initializeTranslations } = await import("../../../src/i18n.ts");
  initializeTranslations("nl", {
    t: (key: string) =>
      ["Keep Draft", "Use Home Assistant", "Compare with Saved"].includes(key)
        ? "Kiezen"
        : key,
  } as unknown as typeof import("vscode").l10n);
  for (const base of [undefined, "alias: Base\n"]) {
    for (const index of [0, 1]) {
      const f = fixture(base);
      window.showQuickPick = async (items: { label: string }[]) => {
        assert.deepEqual(
          items.map((i) => i.label),
          ["Kiezen", "Kiezen", "Kiezen"],
        );
        return items[index];
      };
      await f.resolve();
      assert.equal(
        f.preview(),
        index === 0 ? "alias: Draft\n" : "alias: Saved\n",
      );
    }
  }
});
