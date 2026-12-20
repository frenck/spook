import {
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
import type { Draft, EditorAPI } from "./draft.ts";
import { accessIssue, affectsDraft } from "./incoming.ts";

export function documentSync(
  context: ExtensionContext,
  api: EditorAPI,
  lookup: (uri: Uri) => Draft | undefined,
  changed: (uri: Uri) => void,
  stopInspection: (doc: TextDocument) => void,
  conflictChanged?: () => void,
) {
  let remote: Remote | undefined;
  const queued = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  const requests = new WeakMap<TextDocument, object>();
  const status = window.createStatusBarItem(
    "spook.incoming",
    StatusBarAlignment.Left,
    89,
  );
  status.name = "Spook draft changes";

  function showSave(draft: Draft, home: Remote, host: string) {
    // Recovered drafts can outlive a change in the home's capabilities.
    // Publishing an existing draft reads the stored revision before writing.
    const { capabilities } = home.client.result;
    const supported = draft.isNew
      ? canCreate(home, draft.kind)
      : capabilities.includes(`${draft.kind}.open`) &&
        capabilities.includes(`${draft.kind}.save`);
    if (!supported || workspace.fs.isWritableFileSystem("spook") === false) {
      status.text = "$(lock) Save unavailable";
      status.tooltip = supported
        ? "This draft is read-only."
        : `Update Spook on ${host} and reconnect to save this ${draft.kind}. Your edits stay local.`;
      status.command = undefined;
      return;
    }
    status.text = draft.isNew
      ? "$(cloud-upload) Save to create " + draft.kind
      : "$(cloud-upload) Save to Home Assistant";
    status.tooltip = draft.isNew
      ? `Save to Home Assistant to create this ${draft.kind} on ${host}. Auto Save keeps the draft local.`
      : `Save to Home Assistant publishes this ${draft.kind} to ${host}. Auto Save keeps your edits local.`;
    status.command = "spook.saveDocument";
  }

  function display() {
    const doc = window.activeTextEditor?.document;
    const draft = doc && !doc.isClosed ? lookup(doc.uri) : undefined;
    if (draft?.isNew) {
      const host = homeHost(draft.home);
      if (draft.revision === "creating") {
        status.text = "$(warning) Creation unconfirmed";
        status.tooltip = `Check ${host} for this ${draft.kind} before creating another copy.`;
        status.command = undefined;
      } else if (draft.home !== remote?.home) {
        status.text = "$(plug) Connect to create " + draft.kind;
        status.tooltip = `Connect to ${host} to save this new ${draft.kind} to Home Assistant.`;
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
        status.tooltip += ` The selected category is “${category}”.`;
      }
    } else if (draft?.accessIssue && draft.home === remote?.home) {
      const replaced = draft.accessIssue === "replaced";
      status.text = replaced
        ? "$(warning) Replaced in Home Assistant"
        : "$(warning) No longer editable";
      status.tooltip =
        (replaced
          ? "Another document now uses this ID."
          : "Home Assistant can no longer open this document for editing.") +
        " Select to duplicate your YAML as a new local draft. Save the copy to create it in Home Assistant.";
      status.command = "spook.duplicateDocument";
    } else if (draft && draft.home === remote?.home && draft.conflict) {
      status.text = "$(compare-changes) Changed in Home Assistant";
      status.tooltip =
        "Your edits are still local. Review and merge the changes.";
      status.command = "spook.resolveChanges";
    } else if (draft && doc?.isDirty && !draft.busy) {
      const host = homeHost(draft.home);
      if (draft.home === remote?.home) {
        showSave(draft, remote, host);
      } else {
        status.text = "$(plug) Connect to save";
        status.tooltip = `Connect to ${host} to save this ${draft.kind} to Home Assistant. Auto Save keeps your edits local.`;
        status.command = "spook.connect";
      }
    } else if (draft?.snapshot && !doc?.isDirty) {
      status.text = "$(edit) Local draft";
      status.tooltip =
        "Saved locally only. Review changes before saving to " +
        homeHost(draft.home);
      status.command =
        draft.original === undefined
          ? "spook.localDrafts"
          : "spook.compareOriginal";
    } else if (
      draft?.kind === "dashboard" &&
      draft.home === remote?.home &&
      draft.revision &&
      !draft.busy &&
      !doc?.isDirty &&
      draft.fileText === draft.text
    ) {
      status.text = "$(browser) View Saved Dashboard";
      status.tooltip =
        "Open the saved view at the cursor in Home Assistant, or the saved dashboard if no view matches.";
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
          if (draft.receive(result.saved, doc.getText(), doc.isDirty))
            changed(doc.uri);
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
