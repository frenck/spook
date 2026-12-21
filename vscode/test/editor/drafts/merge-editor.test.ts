import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, TextDocument, Uri } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import { Draft, type EditorAPI } from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
export const commands={}, window={}, workspace={},StatusBarAlignment={};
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

function fixture(base?: string) {
  const home = "https://one.example/";
  let remote = { home } as Remote;
  let text = "alias: Draft\n";
  const draft = new Draft(
    home,
    { kind: "script", id: "script.one" },
    { key: "one", snapshot: { revision: "old", text, base } },
  );
  let attached: Draft | undefined = draft;
  const calls: string[] = [];
  const doc = {
    uri: {
      toString: () => "draft",
      with: () => ({ toString: () => "review" }),
    },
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
        config: { alias: "Saved" },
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
  commands.registerCommand = (_: string, apply: unknown) => {
    commands.apply = apply;
  };
  commands.executeCommand = async () => {
    calls.push("diff");
  };
  let visible = false;
  window.activeTextEditor = undefined;
  const status = {
    accessibilityInformation: { label: "" },
    show() {
      visible = true;
    },
    hide() {
      visible = false;
    },
  };
  window.createStatusBarItem = () => status;
  window.onDidChangeActiveTextEditor = (listener: () => void) => {
    window.activate = listener;
  };
  window.tabGroups = { all: [] };
  window.showQuickPick = async (items: unknown[]) => {
    calls.push("prompt");
    return items[1];
  };
  window.showTextDocument = async () => {
    calls.push("show");
  };
  window.showErrorMessage = () => {
    calls.push("error");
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
  const resolve = registerMerge(
    { subscriptions: [] } as unknown as ExtensionContext,
    api,
    () => remote,
    () => attached,
    () => ({}) as Uri,
    async () => {
      calls.push("persist");
    },
    () => {
      calls.push("changed");
    },
  );
  const uri = { toString: () => "review" };
  return {
    resolve: () => resolve(doc as unknown as TextDocument, draft),
    apply: () => commands.apply(uri),
    close: () => workspace.close({ uri }),
    focusPreview: () => {
      window.activeTextEditor = { document: { uri } };
      window.activate();
      return visible;
    },
    preview: () => workspace.provider.provideTextDocumentContent(uri),
    reconnect: () => {
      remote = { home } as Remote;
    },
    detach: () => {
      attached = undefined;
    },
    doc,
    draft,
    status,
    calls,
    api,
  };
}

test("the merge action announces that publishing requires a separate save", async () => {
  const f = fixture();
  await f.resolve();
  assert.equal(f.focusPreview(), true);
  assert.equal(
    f.status.accessibilityInformation.label,
    "Apply to Draft, Update the local draft. Save separately to publish to Home Assistant.",
  );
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
  assert.ok(f.calls.includes("error"));
  assert.equal(f.preview(), undefined);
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
  assert.equal(f.focusPreview(), true);
  f.draft.markUnavailable("inaccessible");
  assert.equal(f.focusPreview(), false);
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
