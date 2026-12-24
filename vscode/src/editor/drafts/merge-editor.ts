import { t } from "../../i18n.ts";
import { homeName } from "../../connection/home-name.ts";
import {
  commands,
  Range,
  TabInputTextDiff,
  window,
  workspace,
  WorkspaceEdit,
  type ExtensionContext,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { reportError } from "../workspace/document-commands.ts";
import {
  parseDraft,
  render,
  type Draft,
  type EditorAPI,
  type ManagedDocument,
} from "./draft.ts";
import { planMerge, sameContent } from "./merge-plan.ts";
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

type Publish = {
  // Asks about comments and such that Home Assistant does not keep.
  confirm: (draft: Draft, text: string) => Promise<boolean>;
  save: (doc: TextDocument, draft: Draft, text: string) => Promise<void>;
};

export function registerMerge(
  context: ExtensionContext,
  api: EditorAPI,
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
  comparison: (uri: Uri, item: ManagedDocument, beside?: string) => Uri,
  persist: (uri: Uri, draft: Draft) => Promise<void>,
  changed: (doc: TextDocument) => void,
  publish: Publish,
) {
  const reviews = new Map<string, Review>();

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

  function outdated() {
    return new Error(
      t("The draft or connection changed. Resolve changes again."),
    );
  }

  function check(review: Source, version = review.version) {
    if (!valid(review, version)) throw outdated();
  }

  async function closeReview(key: string) {
    reviews.delete(key);
    const tab = window.tabGroups.all
      .flatMap((group) => group.tabs)
      .find(
        (tab) =>
          tab.input instanceof TabInputTextDiff &&
          tab.input.modified.toString() === key,
      );
    if (tab) await window.tabGroups.close(tab);
  }

  async function apply(key: string, review: Review, saving: boolean) {
    const { draft, doc, saved, text } = review;
    check(review);
    // What the draft has now is what gets lost, so ask before it is replaced.
    if (saving && !(await publish.confirm(draft, doc.getText()))) return;
    check(review);
    const latest = await draft.remote(api);
    check(review);
    if (reviews.get(key) !== review) return;
    if (latest.revision !== saved.revision) {
      await closeReview(key);
      void window.showWarningMessage(
        t("Home Assistant changed again, so nothing was saved."),
      );
      await resolve(doc, draft);
      return;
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
    if (sameContent(parseDraft(text, draft.kind), saved.config))
      draft.reset(saved, text);
    else draft.rebase(saved, text);
    reviews.delete(key);
    changed(doc);
    await persist(doc.uri, draft);
    if (!valid(review, version, saved.revision)) return;
    await closeReview(key);
    if (!valid(review, version, saved.revision)) return;
    await window.showTextDocument(doc, { preview: false });
    if (saving && draft.snapshot) {
      if (!valid(review, version, saved.revision)) throw outdated();
      await publish.save(doc, draft, text);
      return;
    }
    window.setStatusBarMessage(
      draft.snapshot
        ? t("Merged into your draft. It is not in Home Assistant yet.")
        : t("Draft matches Home Assistant."),
      4000,
    );
  }

  const applying = (saving: boolean) => async (target?: Uri) => {
    const uri = target ?? window.activeTextEditor?.document.uri;
    if (uri?.scheme !== "spook-merge") return;
    const key = uri.toString();
    const review = reviews.get(key);
    if (review?.draft.busy) return;
    try {
      // A tab from before a window reload has nothing left to apply.
      if (!review) throw outdated();
      review.draft.busy = true;
      try {
        await apply(key, review, saving);
      } finally {
        review.draft.busy = false;
        if (!valid(review)) reviews.delete(key);
      }
    } catch (error) {
      await reportError(
        error,
        review?.doc,
        saving ? "saveDocument" : undefined,
      );
    }
  };

  // The buttons are in the title of the difference, next to what they save.
  context.subscriptions.push(
    commands.registerCommand("spook.applyMerge", applying(false)),
    commands.registerCommand("spook.saveMerge", applying(true)),
    workspace.registerTextDocumentContentProvider("spook-merge", {
      provideTextDocumentContent(uri) {
        const review = reviews.get(uri.toString());
        return review && valid(review) ? review.text : undefined;
      },
    }),
    workspace.onDidCloseTextDocument((doc) =>
      reviews.delete(doc.uri.toString()),
    ),
  );

  async function read(doc: TextDocument, draft: Draft) {
    const remote = current();
    if (!remote || remote.home !== draft.home)
      throw new Error(t("Connect to the draft’s home first."));
    const source: Source = {
      doc,
      draft,
      remote,
      version: doc.version,
      revision: draft.revision,
      ref: draft.ref,
    };
    check(source);
    const saved = await draft.remote(api);
    check(source);
    return { source, saved };
  }

  // Both sides can end up with the same. Then there is nothing left to save.
  async function matches({ doc, draft }: Source, saved: ManagedDocument) {
    const text = doc.getText();
    if (!sameContent(parseDraft(text, draft.kind), saved.config)) return false;
    draft.reset(saved, text);
    changed(doc);
    await persist(doc.uri, draft);
    window.setStatusBarMessage(t("Draft matches Home Assistant."), 4000);
    return true;
  }

  async function resolve(doc: TextDocument, draft: Draft) {
    const { source, saved } = await read(doc, draft);
    if (saved.revision === source.revision) {
      window.setStatusBarMessage(
        t("No incoming changes from Home Assistant."),
        3000,
      );
      return;
    }
    if (await matches(source, saved)) return;
    const proposed = await propose(
      draft,
      doc.getText(),
      saved,
      () => check(source),
      async () => {
        await commands.executeCommand(
          "vscode.diff",
          comparison(doc.uri, saved),
          doc.uri,
          `${draft.ref.id} · ${homeName(draft.home)} · Saved ↔ Draft`,
        );
      },
    );
    if (typeof proposed === "string") await review(source, saved, proposed);
  }

  // For a save that found another version in the home. Says whether it could
  // take care of that without a question.
  async function combine(doc: TextDocument, draft: Draft) {
    // Somebody who went on in another tab should not be pulled out of it.
    if (
      draft.original === undefined ||
      window.activeTextEditor?.document !== doc
    )
      return false;
    const { source, saved } = await read(doc, draft);
    if (saved.revision === source.revision) return false;
    if (await matches(source, saved)) return true;

    const text = doc.getText();
    const plan = planMerge(
      parseDraft(draft.original, draft.kind),
      parseDraft(text, draft.kind),
      saved.config,
    );
    if (plan.conflicts.length) return false;
    await review(source, saved, mergeYaml(text, draft.kind, plan.resolve([])));
    void window.showInformationMessage(
      t(
        "Home Assistant has changes that are not in your draft, so nothing was saved yet. They fit together with yours. Review both, then select {0}.",
        t("Save Both Changes"),
      ),
    );
    return true;
  }

  async function review(
    source: Source,
    saved: ManagedDocument,
    proposed: string,
  ) {
    const { doc, draft } = source;
    const text = doc.getText().includes("\r\n")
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
        comparison(doc.uri, saved, text),
        uri,
        `${draft.ref.id} · ${homeName(draft.home)} · Saved ↔ Proposed draft`,
        { preview: false },
      );
      check(review);
    } catch (error) {
      reviews.delete(uri.toString());
      throw error;
    }
  }

  return { resolve, combine };
}
