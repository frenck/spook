import {
  commands,
  Range,
  StatusBarAlignment,
  TabInputTextDiff,
  window,
  workspace,
  WorkspaceEdit,
  type ExtensionContext,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import {
  parseDraft,
  render,
  type Draft,
  type EditorAPI,
  type ManagedDocument,
} from "./draft.ts";
import { planMerge } from "./merge-plan.ts";
import { mergeYaml } from "./merge-yaml.ts";

type Review = {
  doc: TextDocument;
  draft: Draft;
  remote: Remote;
  version: number;
  revision: string;
  saved: ManagedDocument;
  text: string;
};

function summary(value: unknown) {
  if (value === undefined) return "Removed";
  const text = JSON.stringify(value);
  return text.length > 140 ? text.slice(0, 139) + "…" : text;
}

async function propose(
  draft: Draft,
  text: string,
  saved: ManagedDocument,
  compare: () => Promise<void>,
) {
  const local = parseDraft(text, draft.kind);
  if (draft.original === undefined) {
    const choice = await window.showQuickPick(
      ["Keep Draft", "Use Home Assistant", "Compare with Saved"],
      {
        title: draft.ref.id,
        placeHolder:
          "The original is unavailable. Choose a whole version to review.",
      },
    );
    if (!choice) return;
    if (choice === "Compare with Saved") return compare();
    return choice === "Keep Draft" ? text : render(saved.config);
  }
  const plan = planMerge(
    parseDraft(draft.original, draft.kind),
    local,
    saved.config,
  );
  const choices: ("local" | "remote")[] = [];
  for (const [index, conflict] of plan.conflicts.entries()) {
    const pick = await window.showQuickPick(
      [
        { label: "Keep Draft", detail: summary(conflict.local) },
        { label: "Use Home Assistant", detail: summary(conflict.remote) },
        {
          label: "Compare with Saved",
          detail: "Open the full diff. Run Resolve Changes again when ready.",
        },
      ],
      {
        title: `${draft.ref.id} · ${index + 1}/${plan.conflicts.length} · ${conflict.path.join(".")}`,
        placeHolder: "Original: " + summary(conflict.base),
      },
    );
    if (!pick) return;
    if (pick.label === "Compare with Saved") return compare();
    choices.push(pick.label === "Keep Draft" ? "local" : "remote");
  }
  return mergeYaml(text, draft.kind, plan.resolve(choices));
}

export function registerMerge(
  context: ExtensionContext,
  api: EditorAPI,
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
  comparison: (uri: Uri, item: ManagedDocument) => Uri,
  persist: (uri: Uri, draft: Draft) => Promise<void>,
  changed: (doc: TextDocument) => void,
) {
  const reviews = new Map<string, Review>();
  const status = window.createStatusBarItem(
    "spook.merge",
    StatusBarAlignment.Left,
    90,
  );
  status.text = "$(check) Apply to Draft";
  status.tooltip =
    "Update the local draft. Save separately to publish to Home Assistant.";
  status.command = "spook.applyMerge";
  function display() {
    const uri = window.activeTextEditor?.document.uri;
    if (uri && reviews.has(uri.toString())) status.show();
    else status.hide();
  }

  function check(review: Review) {
    const { doc, draft, remote, version, revision } = review;
    if (
      doc.isClosed ||
      doc.version !== version ||
      current() !== remote ||
      lookup(doc.uri) !== draft ||
      draft.revision !== revision
    )
      throw new Error(
        "The draft or connection changed. Resolve changes again.",
      );
  }

  async function apply(uri = window.activeTextEditor?.document.uri) {
    if (!uri) return;
    const key = uri.toString();
    const review = reviews.get(key);
    if (!review) return;
    const { draft, doc, saved, text } = review;
    if (draft.busy) return;
    draft.busy = true;
    try {
      check(review);
      const latest = await draft.remote(api);
      check(review);
      if (!reviews.has(key)) return;
      if (latest.revision !== saved.revision)
        throw new Error(
          "Home Assistant changed again. Resolve changes again from the draft.",
        );
      if (doc.getText() !== text) {
        const edit = new WorkspaceEdit();
        edit.replace(
          doc.uri,
          new Range(doc.positionAt(0), doc.positionAt(doc.getText().length)),
          text,
        );
        if (
          !(await workspace.applyEdit(edit)) ||
          doc.isClosed ||
          doc.getText() !== text
        )
          throw new Error(
            "Could not apply the merge. Check the draft before saving.",
          );
      }
      draft.rebase(saved, text);
      reviews.delete(key);
      display();
      changed(doc);
      await persist(doc.uri, draft);
      const tab = window.tabGroups.all
        .flatMap((group) => group.tabs)
        .find(
          (tab) =>
            tab.input instanceof TabInputTextDiff &&
            tab.input.modified.toString() === key,
        );
      if (tab) await window.tabGroups.close(tab);
      await window.showTextDocument(doc, { preview: false });
      window.setStatusBarMessage(
        draft.snapshot
          ? "Merged locally. Save to publish to Home Assistant."
          : "Draft matches Home Assistant.",
        4000,
      );
    } catch (error) {
      void window.showErrorMessage(
        error instanceof Error ? error.message : "Could not merge changes.",
      );
    } finally {
      draft.busy = false;
    }
  }

  context.subscriptions.push(
    status,
    commands.registerCommand("spook.applyMerge", apply),
    workspace.registerTextDocumentContentProvider("spook-merge", {
      provideTextDocumentContent: (uri) => reviews.get(uri.toString())?.text,
    }),
    workspace.onDidCloseTextDocument((doc) =>
      reviews.delete(doc.uri.toString()),
    ),
    window.onDidChangeActiveTextEditor(display),
  );

  return async function resolve(doc: TextDocument, draft: Draft) {
    const remote = current();
    if (!remote || remote.home !== draft.home)
      throw new Error("Connect to the draft’s home first.");
    const version = doc.version;
    const revision = draft.revision;
    const local = doc.getText();
    const saved = await draft.remote(api);
    if (saved.revision === revision) {
      window.setStatusBarMessage(
        "No incoming changes from Home Assistant.",
        3000,
      );
      return;
    }
    const proposed = await propose(draft, local, saved, async () => {
      if (doc.isClosed) return;
      await commands.executeCommand(
        "vscode.diff",
        comparison(doc.uri, saved),
        doc.uri,
        `${draft.ref.id} · ${new URL(draft.home).host} · Saved ↔ Draft`,
      );
    });
    if (typeof proposed !== "string") return;
    const text = local.includes("\r\n")
      ? proposed.replace(/\r?\n/g, "\r\n")
      : proposed;
    const review = { doc, draft, remote, version, revision, saved, text };
    check(review);
    await window.showTextDocument(doc, { preview: false });
    const uri = doc.uri.with({
      scheme: "spook-merge",
      query: crypto.randomUUID(),
    });
    reviews.set(uri.toString(), review);
    try {
      await commands.executeCommand(
        "vscode.diff",
        comparison(doc.uri, saved),
        uri,
        `${draft.ref.id} · ${new URL(draft.home).host} · Saved ↔ Proposed draft`,
        { preview: false },
      );
    } catch (error) {
      reviews.delete(uri.toString());
      throw error;
    }
  };
}
