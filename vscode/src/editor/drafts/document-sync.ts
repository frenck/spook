import { t } from "../../i18n.ts";
import {
  commands,
  window,
  workspace,
  StatusBarAlignment,
  type ExtensionContext,
  type TextDocument,
  type Uri,
} from "vscode";
import { displayName, homeHost } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { accessible } from "../accessibility.ts";
import { canCreate } from "./create.ts";
import type { Draft, EditorAPI, Snapshot } from "./draft.ts";
import { accessIssue, affectsDraft } from "./incoming.ts";

export function documentSync(
  context: ExtensionContext,
  api: EditorAPI,
  lookup: (uri: Uri) => Draft | undefined,
  changed: (uri: Uri) => void,
  stopInspection: (doc: TextDocument) => void,
  conflictChanged?: () => void,
  retirePrevious?: (uri: Uri, draft: Draft, saved?: Snapshot) => void,
) {
  let remote: Remote | undefined;
  const queued = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  const requests = new WeakMap<TextDocument, object>();
  const status = window.createStatusBarItem(
    "spook.incoming",
    StatusBarAlignment.Left,
    89,
  );
  status.name = t("Spook draft changes");

  function showSave(draft: Draft, home: Remote, host: string) {
    // Recovered drafts can outlive a change in the home's capabilities.
    // Publishing an existing draft reads the stored revision before writing.
    const { capabilities } = home.client.result;
    const supported = draft.isNew
      ? canCreate(home, draft.kind)
      : capabilities.includes(`${draft.kind}.open`) &&
        capabilities.includes(`${draft.kind}.save`);
    if (!supported || workspace.fs.isWritableFileSystem("spook") === false) {
      status.text = "$(lock) " + t("Save unavailable");
      status.tooltip = supported
        ? t("This draft is read-only.")
        : t(
            "Update Spook on {0} and reconnect to save this {1}. Your edits stay local.",
            host,
            t(draft.kind),
          );
      status.command = undefined;
      return;
    }
    status.text = draft.isNew
      ? "$(cloud-upload) " + t("Save to create {0}", t(draft.kind))
      : "$(cloud-upload) " + t("Save to Home Assistant");
    status.tooltip = draft.isNew
      ? t(
          "Save to Home Assistant to create this {0} on {1}. Auto Save keeps the draft local.",
          t(draft.kind),
          host,
        )
      : t(
          "Save to Home Assistant publishes this {0} to {1}. Auto Save keeps your edits local.",
          t(draft.kind),
          host,
        );
    status.command = "spook.saveDocument";
  }

  // Menus only offer the previous revision when there is one to go back to.
  let previousRevision = false;
  function showPrevious(available: boolean) {
    if (available === previousRevision) return;
    previousRevision = available;
    void commands.executeCommand(
      "setContext",
      "spook.previousRevision",
      available,
    );
  }

  function display() {
    const doc = window.activeTextEditor?.document;
    const draft = doc && !doc.isClosed ? lookup(doc.uri) : undefined;
    showPrevious(!!draft?.hasPrevious);
    if (draft?.isNew) {
      const host = homeHost(draft.home);
      if (draft.revision === "creating") {
        status.text = "$(warning) " + t("Creation unconfirmed");
        status.tooltip = t(
          "Check {0} for this {1} before creating another copy.",
          host,
          t(draft.kind),
        );
        status.command = undefined;
      } else if (draft.home !== remote?.home) {
        status.text = "$(plug) " + t("Connect to create {0}", t(draft.kind));
        status.tooltip = t(
          "Connect to {0} to save this new {1} to Home Assistant.",
          host,
          t(draft.kind),
        );
        status.command = "spook.connect";
      } else {
        showSave(draft, remote, host);
      }
      const category = displayName(draft.pendingCategory?.name, "");
      if (category && draft.revision !== "creating") {
        const chars = Array.from(category);
        status.text +=
          " · " +
          (chars.length > 24 ? chars.slice(0, 23).join("") + "…" : category);
        status.tooltip += " " + t("The selected category is “{0}”.", category);
      }
    } else if (draft?.accessIssue && draft.home === remote?.home) {
      const replaced = draft.accessIssue === "replaced";
      status.text = replaced
        ? "$(warning) " + t("Replaced in Home Assistant")
        : "$(warning) " + t("No longer editable");
      status.tooltip =
        (replaced
          ? t("Another document now uses this ID.")
          : t("Home Assistant can no longer open this document for editing.")) +
        " " +
        t(
          "Select to duplicate your YAML as a new local draft. Save the copy to create it in Home Assistant.",
        );
      status.command = "spook.duplicateDocument";
    } else if (draft && draft.home === remote?.home && draft.conflict) {
      status.text = "$(compare-changes) " + t("Changed in Home Assistant");
      status.tooltip = t(
        "Your edits are still local. Review and merge the changes.",
      );
      status.command = "spook.resolveChanges";
    } else if (draft && doc?.isDirty && !draft.busy) {
      const host = homeHost(draft.home);
      if (draft.home === remote?.home) {
        showSave(draft, remote, host);
      } else {
        status.text = "$(plug) " + t("Connect to save");
        status.tooltip = t(
          "Connect to {0} to save this {1} to Home Assistant. Auto Save keeps your edits local.",
          host,
          t(draft.kind),
        );
        status.command = "spook.connect";
      }
    } else if (draft?.snapshot && !doc?.isDirty) {
      status.text = "$(edit) " + t("Local draft");
      status.tooltip = t(
        "Saved locally only. Review changes before saving to {0}",
        homeHost(draft.home),
      );
      status.command =
        draft.original === undefined
          ? "spook.localDrafts"
          : "spook.compareDocument";
    } else if (
      draft?.kind === "dashboard" &&
      draft.home === remote?.home &&
      draft.revision &&
      !draft.busy &&
      !doc?.isDirty &&
      draft.fileText === draft.text
    ) {
      status.text = "$(browser) " + t("View Saved Dashboard");
      status.tooltip = t(
        "Open the saved view at the cursor in Home Assistant, or the saved dashboard if no view matches.",
      );
      status.command = "spook.viewDashboard";
    } else {
      status.command = undefined;
      status.hide();
      return;
    }
    // Keyboard focus should announce where a save goes, even without hover.
    status.accessibilityInformation = accessible(
      status.command !== "spook.saveDocument" &&
        status.text.replace(/^\$\([a-z-]+\) /, ""),
      typeof status.tooltip === "string" && status.tooltip,
    );
    status.show();
  }

  function cancel(doc: TextDocument) {
    clearTimeout(queued.get(doc));
    queued.delete(doc);
    requests.delete(doc);
  }

  function schedule(doc: TextDocument, type?: string, event?: unknown) {
    const draft = lookup(doc.uri);
    const home = remote;
    if (
      !home ||
      !draft ||
      draft.isNew ||
      draft.home !== home.home ||
      (type && !affectsDraft(type, event, draft))
    )
      return;
    cancel(doc);
    const token = {};
    requests.set(doc, token);
    queued.set(
      doc,
      setTimeout(async () => {
        queued.delete(doc);
        if (doc.isClosed || home !== remote) return;
        if (draft.busy) {
          schedule(doc);
          return;
        }
        const revision = draft.revision;
        const result = await draft.remote(api).then(
          (saved) => ({ saved }),
          (error) => ({ issue: accessIssue(error) }),
        );
        if (
          doc.isClosed ||
          home !== remote ||
          requests.get(doc) !== token ||
          lookup(doc.uri) !== draft
        )
          return;
        if (draft.busy || draft.revision !== revision) {
          schedule(doc);
          return;
        }
        const previous = draft.accessIssue ?? draft.conflict;
        if ("saved" in result) {
          if (result.saved.revision !== revision) stopInspection(doc);
          const recovery = draft.recovery;
          if (draft.receive(result.saved, doc.getText(), doc.isDirty))
            changed(doc.uri);
          if (recovery?.previous && !draft.recovery)
            retirePrevious?.(doc.uri, draft, recovery);
        } else if (result.issue) {
          stopInspection(doc);
          draft.markUnavailable(result.issue);
        }
        if (previous !== (draft.accessIssue ?? draft.conflict))
          conflictChanged?.();
        display();
      }, 250),
    );
  }

  function refresh(type?: string, event?: unknown) {
    for (const editor of window.visibleTextEditors)
      schedule(editor.document, type, event);
    display();
  }
  function changeHome(next?: Remote) {
    for (const doc of queued.keys()) cancel(doc);
    if (remote !== next) {
      for (const doc of workspace.textDocuments) {
        const draft = lookup(doc.uri);
        if (draft) draft.accessIssue = undefined;
      }
    }
    remote = next;
    refresh();
  }
  context.subscriptions.push(
    status,
    window.onDidChangeActiveTextEditor(display),
    window.onDidChangeVisibleTextEditors(() => refresh()),
    window.onDidChangeWindowState((state) => {
      if (state.focused) refresh();
    }),
    workspace.onDidCloseTextDocument((doc) => {
      cancel(doc);
      if (window.activeTextEditor?.document === doc) display();
    }),
    workspace.onDidSaveTextDocument(display),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      const draft = lookup(document.uri);
      if (!draft) return;
      if (!contentChanges.length) {
        if (window.activeTextEditor?.document === document) display();
        return;
      }
      draft.editorChanged(document.getText(), document.isDirty);
      if (draft.conflict && !document.isDirty && !draft.snapshot)
        schedule(document);
      display();
    }),
    {
      dispose: () => {
        remote = undefined;
        for (const doc of queued.keys()) cancel(doc);
      },
    },
  );
  return { changeHome, refresh, display };
}
