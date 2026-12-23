import { t } from "../../i18n.ts";
import { homeHost } from "../../connection/home.ts";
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
import { accessible } from "../accessibility.ts";
import {
  parseDraft,
  render,
  type Draft,
  type EditorAPI,
  type ManagedDocument,
} from "./draft.ts";
import { planMerge } from "./merge-plan.ts";
import { mergeYaml } from "./merge-yaml.ts";

type Source = {
  doc: TextDocument;
  draft: Draft;
  remote: Remote;
  version: number;
  revision: string;
  ref: Draft["ref"];
};

type Review = Source & {
  saved: ManagedDocument;
  text: string;
};

function summary(value: unknown) {
  if (value === undefined) return t("Removed");
  const text = JSON.stringify(value);
  return text.length > 140 ? text.slice(0, 139) + "…" : text;
}

async function propose(
  draft: Draft,
  text: string,
  saved: ManagedDocument,
  check: () => void,
  compare: () => Promise<void>,
) {
  const local = parseDraft(text, draft.kind);
  const keep = { label: t("Keep Draft"), id: "local" as const };
  const useSaved = { label: t("Use Home Assistant"), id: "remote" as const };
  const compareSaved = {
    label: t("Compare with Saved"),
    id: "compare" as const,
  };
  if (draft.original === undefined) {
    const choice = await window.showQuickPick([keep, useSaved, compareSaved], {
      title: draft.ref.id,
      placeHolder: t(
        "The original is unavailable. Choose a whole version to review.",
      ),
    });
    if (!choice) return;
    check();
    if (choice.id === "compare") return compare();
    return choice.id === "local" ? text : render(saved.config);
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
        { ...keep, detail: summary(conflict.local) },
        { ...useSaved, detail: summary(conflict.remote) },
        {
          ...compareSaved,
          detail: t(
            "Open the full diff. Run Resolve Changes again when ready.",
          ),
        },
      ],
      {
        title: `${draft.ref.id} · ${index + 1}/${plan.conflicts.length} · ${conflict.path.join(".")}`,
        placeHolder: t("Original: {0}", summary(conflict.base)),
      },
    );
    if (!pick) return;
    check();
    if (pick.id === "compare") return compare();
    choices.push(pick.id);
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
  status.text = "$(check) " + t("Apply to Draft");
  status.tooltip = t(
    "Update the local draft. Save separately to publish to Home Assistant.",
  );
  status.accessibilityInformation = accessible(
    t("Apply to Draft"),
    status.tooltip,
  );
  status.command = "spook.applyMerge";
  function display() {
    const uri = window.activeTextEditor?.document.uri;
    const review = uri && reviews.get(uri.toString());
    if (review && valid(review)) status.show();
    else status.hide();
  }

  function valid(
    review: Source,
    version = review.version,
    revision = review.revision,
  ) {
    const { doc, draft, remote, ref } = review;
    return (
      !doc.isClosed &&
      doc.version === version &&
      current() === remote &&
      remote.home === draft.home &&
      lookup(doc.uri) === draft &&
      !draft.accessIssue &&
      draft.ref === ref &&
      draft.revision === revision
    );
  }

  function check(review: Source, version = review.version) {
    if (!valid(review, version))
      throw new Error(
        t("The draft or connection changed. Resolve changes again."),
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
      if (reviews.get(key) !== review) return;
      if (latest.revision !== saved.revision) {
        reviews.delete(key);
        throw new Error(
          t(
            "Home Assistant changed again. Resolve changes again from the draft.",
          ),
        );
      }
      let version = review.version;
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
            t("Could not apply the merge. Check the draft before saving."),
          );
        version++;
      }
      check(review, version);
      if (reviews.get(key) !== review) return;
      draft.rebase(saved, text);
      reviews.delete(key);
      display();
      changed(doc);
      await persist(doc.uri, draft);
      if (!valid(review, version, saved.revision)) return;
      const tab = window.tabGroups.all
        .flatMap((group) => group.tabs)
        .find(
          (tab) =>
            tab.input instanceof TabInputTextDiff &&
            tab.input.modified.toString() === key,
        );
      if (tab) await window.tabGroups.close(tab);
      if (!valid(review, version, saved.revision)) return;
      await window.showTextDocument(doc, { preview: false });
      window.setStatusBarMessage(
        draft.snapshot
          ? t("Merged into your draft. It is not in Home Assistant yet.")
          : t("Draft matches Home Assistant."),
        4000,
      );
    } catch (error) {
      if (reviews.get(key) === review && !valid(review)) reviews.delete(key);
      display();
      void window.showErrorMessage(
        error instanceof Error ? error.message : t("Could not merge changes."),
      );
    } finally {
      draft.busy = false;
    }
  }

  context.subscriptions.push(
    status,
    commands.registerCommand("spook.applyMerge", apply),
    workspace.registerTextDocumentContentProvider("spook-merge", {
      provideTextDocumentContent(uri) {
        const review = reviews.get(uri.toString());
        return review && valid(review) ? review.text : undefined;
      },
    }),
    workspace.onDidCloseTextDocument((doc) =>
      reviews.delete(doc.uri.toString()),
    ),
    window.onDidChangeActiveTextEditor(display),
  );

  return async function resolve(doc: TextDocument, draft: Draft) {
    const remote = current();
    if (!remote || remote.home !== draft.home)
      throw new Error(t("Connect to the draft’s home first."));
    const version = doc.version;
    const revision = draft.revision;
    const source = { doc, draft, remote, version, revision, ref: draft.ref };
    check(source);
    const local = doc.getText();
    const saved = await draft.remote(api);
    check(source);
    if (saved.revision === revision) {
      window.setStatusBarMessage(
        t("No incoming changes from Home Assistant."),
        3000,
      );
      return;
    }
    const proposed = await propose(
      draft,
      local,
      saved,
      () => check(source),
      async () => {
        await commands.executeCommand(
          "vscode.diff",
          comparison(doc.uri, saved),
          doc.uri,
          `${draft.ref.id} · ${homeHost(draft.home)} · Saved ↔ Draft`,
        );
      },
    );
    if (typeof proposed !== "string") return;
    const text = local.includes("\r\n")
      ? proposed.replace(/\r?\n/g, "\r\n")
      : proposed;
    const review = { ...source, saved, text };
    check(review);
    await window.showTextDocument(doc, { preview: false });
    check(review);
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
        `${draft.ref.id} · ${homeHost(draft.home)} · Saved ↔ Proposed draft`,
        { preview: false },
      );
      check(review);
    } catch (error) {
      reviews.delete(uri.toString());
      display();
      throw error;
    }
  };
}
