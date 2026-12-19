import {
  commands,
  languages,
  Location,
  Position,
  Range,
  Uri,
  window,
  workspace,
  WorkspaceEdit,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import type { Remote } from "../connection/session.ts";
import {
  entityReference,
  render,
  type DocumentKind,
  type DocumentRef,
  type Draft,
  type ManagedDocument,
  type EditorAPI,
} from "./drafts/draft.ts";
import type { RunSource } from "./runs/trace-viewer.ts";
import { registerEntityInvestigation } from "./runs/entity-investigation.ts";
import { registerHistory } from "./runs/run-history.ts";
import { registerInspection } from "./inspection/inspect-editor.ts";
import { showDashboard } from "./dashboards/dashboard-browser.ts";
import { dashboardCursor } from "./dashboards/dashboard-position.ts";
import { dashboardLinks } from "./dashboards/dashboard-routes.ts";
import {
  dashboardLocation,
  openDashboards,
} from "./dashboards/dashboard-navigation.ts";
import { documentReference } from "./completion/action-position.ts";
import { registerActionCompletion } from "./completion/action-completion.ts";
import { homeData, watchHome, type HomeData } from "./home/home-data.ts";
import { registerVariableTools } from "./variables/variable-tools.ts";
import { registerLiveEditor } from "./live/live-editor.ts";
import { registerYamlEditor } from "./yaml/yaml-editor.ts";
import { documentManagement } from "./drafts/manage-editor.ts";
import { registerCreation } from "./drafts/create-editor.ts";
import { registerExplorer } from "./workspace/home-explorer.ts";
import type { ExplorerFile } from "./workspace/explorer-model.ts";
import { registerMerge } from "./drafts/merge-editor.ts";
import { documentSync } from "./drafts/document-sync.ts";
import { registerTargetProblems } from "./targets/target-problems.ts";
import { registerValidation } from "./validation/validation-editor.ts";
import { registerAudit } from "./targets/audit-editor.ts";
import { registerSearch } from "./search/search-editor.ts";
import { registerFiles } from "./workspace/draft-files.ts";

export function registerDocuments(
  context: ExtensionContext,
  api: EditorAPI,
  select: () => Promise<Remote | undefined>,
  startup?: () => Promise<unknown>,
) {
  const {
    attach,
    sourceUri,
    referenceUri,
    file,
    persist,
    comparison,
    lookup,
    mounted,
    changed,
  } = registerFiles(context, api, startup);
  const updateTree = registerExplorer(context, lookup, openReference);
  function explorer(remote?: Remote) {
    updateTree(remote);
    mounted.update(remote);
  }
  const live = registerLiveEditor(context, lookup);
  let connected: Remote | undefined;
  const validation = registerValidation(context, lookup, () => connected);
  const inspection = registerInspection(context, api, () => connected);
  const sync = documentSync(context, api, lookup, changed, inspection.changed);
  const resolveChanges = registerMerge(
    context,
    api,
    () => connected,
    lookup,
    comparison,
    persist,
    inspection.changed,
  );
  let data: HomeData | undefined;
  let stopWatching: (() => void) | undefined;
  function dataFor(doc: TextDocument) {
    if (connected && lookup(doc.uri)?.home === connected.home) return data;
  }
  const updateTargets = registerTargetProblems(context, lookup, dataFor);
  const changeYamlHome = registerYamlEditor(context, lookup, dataFor);
  const variableDefinition = registerVariableTools(context, lookup);
  const definitions = languages.registerDefinitionProvider(
    { scheme: "spook" },
    {
      async provideDefinition(doc, position, token) {
        const draft = lookup(doc.uri);
        const remote = connected;
        if (!draft) return;
        const text = doc.getText();
        const offset = doc.offsetAt(position);
        const variable = variableDefinition(doc, position);
        if (variable) return variable;
        const link =
          draft.kind === "dashboard"
            ? dashboardLinks(text).find(
                ({ start, end }) => start <= offset && offset <= end,
              )
            : undefined;
        const id = link?.path.split("/")[1];
        if (link && id) {
          const open = openDashboards(draft.home, lookup).get(id);
          if (open) return dashboardLocation(open, id, link.path);
        }
        if (!remote || draft.home !== remote.home) return;
        const version = doc.version;
        const stale = () =>
          token.isCancellationRequested ||
          remote !== connected ||
          doc.isClosed ||
          doc.version !== version;
        try {
          let ref: DocumentRef;
          if (id) {
            const dashboards = await dataFor(doc)?.dashboard.dashboards();
            if (
              stale() ||
              !dashboards?.some(
                (item) => item.editable && item.path === "/" + id,
              )
            )
              return;
            ref = { kind: "dashboard", id };
          } else {
            const entityId = documentReference(
              text,
              offset,
              draft.kind === "dashboard" ? dashboardCursor : undefined,
            );
            if (!entityId) return;
            ref = entityReference(entityId);
          }
          const item = await api.open(draft.home, ref);
          if (stale()) return;
          const uri = await attach(draft.home, ref, item);
          if (stale()) return;
          if (link) {
            const target = await workspace.openTextDocument(uri);
            if (!stale()) return dashboardLocation(target, ref.id, link.path);
            return;
          }
          return new Location(uri, new Position(0, 0));
        } catch {
          // Stale links and unmanaged objects may have no editable definition.
          return;
        }
      },
    },
  );

  async function open(kind?: DocumentKind) {
    const selection = await api.choose(kind);
    if (!selection) return;
    const { home, ref } = selection;
    if (connected?.home === home) await openReference(connected, ref);
  }

  async function openReference(remote: Remote, ref: DocumentRef) {
    if (!remote || connected !== remote) return;
    const item = await api.open(remote.home, ref);
    if (connected !== remote) return;
    return show(remote.home, ref, item);
  }

  async function show(home: string, ref: DocumentRef, item: ManagedDocument) {
    const uri = await attach(home, ref, item);
    const doc = await workspace.openTextDocument(uri);
    await window.showTextDocument(doc, { preview: false });
    return doc;
  }

  async function reopenDraft({ home, domain, id, key, source }: RunSource) {
    const remote = connected;
    if (!remote || remote.home !== home)
      throw new Error(
        "Connect to the home that owns this " + domain + " first.",
      );
    const ref = { kind: domain, id };
    const item = await api.open(home, ref);
    if (remote !== connected || item.key !== key)
      throw new Error(
        "The original " +
          domain +
          " is no longer available on this connection.",
      );
    const uri = await attach(home, ref, item);
    if (uri.toString() !== source.toString())
      throw new Error("Could not identify the original draft.");
    return workspace.openTextDocument(uri);
  }

  async function compare(doc: TextDocument, draft: Draft) {
    const item = await draft.remote(api);
    const uri = comparison(doc.uri, item);
    await commands.executeCommand(
      "vscode.diff",
      uri,
      doc.uri,
      `${draft.ref.id} · ${draft.home} · Saved ↔ Draft`,
    );
  }

  async function reload(doc: TextDocument, draft: Draft) {
    const version = doc.version;
    const item = await draft.remote(api);
    const choice = await window.showWarningMessage(
      `Replace the draft of ${draft.ref.id} with the saved ${draft.kind} from ${draft.home}?`,
      { modal: true, detail: "Local changes will be discarded." },
      "Reload",
    );
    if (!choice) return;
    if (doc.isClosed || version !== doc.version)
      throw new Error("The draft changed. Reload cancelled.");
    const edit = new WorkspaceEdit();
    edit.replace(
      doc.uri,
      new Range(doc.positionAt(0), doc.positionAt(doc.getText().length)),
      render(item.config),
    );
    if (!(await workspace.applyEdit(edit)))
      throw new Error("Could not replace the draft.");
    inspection.changed(doc);
    draft.reset(item);
    await persist(doc.uri, draft);
    if (!doc.isClosed) await doc.save();
  }

  async function save(doc: TextDocument, draft: Draft, expected?: string) {
    if (expected !== undefined && expected !== doc.getText())
      throw new Error(
        "The draft changed during rename. Review the local edits before saving.",
      );
    if (doc.isDirty && !(await doc.save()))
      throw new Error("Could not stage this draft locally.");
    if (
      doc.isClosed ||
      doc.isDirty ||
      doc.getText() !== draft.text ||
      (expected !== undefined && expected !== draft.text)
    )
      throw new Error(
        "The draft changed. Save again to publish the latest edit.",
      );
    if (!draft.snapshot) {
      window.setStatusBarMessage("Spook: No local changes", 2500);
      return;
    }
    const submitted = doc.getText();
    const remote = connected;
    const version = doc.version;
    let result;
    try {
      result = await draft.publish(api, submitted);
    } catch (error) {
      // Only a definitive rejection warrants a read-only follow-up. Never retry
      // the write or diagnose a newer buffer as the rejected draft.
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "invalid_config" &&
        remote &&
        remote === connected &&
        remote.client.result.capabilities.includes("editor.validate") &&
        !doc.isClosed &&
        version === doc.version &&
        lookup(doc.uri) === draft
      ))
        throw error;
      try {
        await validation.rejected(doc, draft);
      } catch {
        throw error;
      }
      return;
    }
    explorer(connected);
    inspection.changed(doc);
    // A closed editor may already have been reopened with a newer local draft.
    if (!doc.isClosed) {
      live.paint(doc);
      try {
        await persist(doc.uri, draft);
      } catch {
        void window.showWarningMessage(
          "Saved to Home Assistant, but the local recovery copy could not be updated.",
        );
      }
    }
    if (!result.loaded)
      void window.showWarningMessage(
        `Saved, but reload was not confirmed. ${result.load_error ?? ""}`,
      );
    else
      window.setStatusBarMessage(
        `$(check) Saved ${draft.ref.id} on ${new URL(draft.home).host}${draft.text !== submitted || doc.getText() !== submitted ? " · Newer edits remain local" : ""}`,
        4000,
      );
  }

  function dashboard(destination: "beside" | "external" | "copy") {
    return (doc: TextDocument, draft: Draft) =>
      showDashboard(
        doc,
        draft,
        connected?.home === draft.home ? api : undefined,
        destination,
      );
  }

  function command(
    name: string,
    action:
      | DocumentKind
      | "all"
      | ((doc: TextDocument, draft: Draft) => Promise<void>),
  ) {
    return commands.registerCommand(
      "spook." + name,
      async (target?: Uri | ExplorerFile) => {
        let doc = window.activeTextEditor?.document;
        try {
          if (typeof action === "string") {
            await open(action === "all" ? undefined : action);
            return;
          }
          if (
            target instanceof Uri &&
            mounted.path(target) &&
            doc?.uri.toString() !== target.toString()
          ) {
            const remote = connected;
            const entry = await mounted.entry(target);
            if (!remote || connected !== remote) return;
            doc = await openReference(remote, entry.ref);
          }
          if (target && !(target instanceof Uri)) {
            doc = await openReference(target.remote, target.ref);
            if (!doc || target.remote !== connected) return;
          }
          if (
            !doc ||
            doc.uri.scheme !== "spook" ||
            (target instanceof Uri && target.toString() !== doc.uri.toString())
          )
            throw new Error("Select a Spook draft first.");
          const { draft } = file(doc.uri);
          if (draft.busy)
            throw new Error(
              "An operation is already in progress for this draft.",
            );
          draft.busy = true;
          try {
            await action(doc, draft);
            if (name === "deleteDocument" || name === "renameDocument")
              explorer(connected);
          } finally {
            draft.busy = false;
            sync.display();
          }
        } catch (error) {
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === "conflict"
          ) {
            if (doc?.uri.scheme !== "spook" || doc.isClosed) return;
            const choice = await window.showWarningMessage(
              error.message,
              "Resolve Changes…",
              "Compare with Saved",
            );
            if (choice && !doc.isClosed) {
              await window.showTextDocument(doc);
              await commands.executeCommand(
                choice === "Compare with Saved"
                  ? "spook.compareDocument"
                  : "spook.resolveChanges",
                doc.uri,
              );
            }
            return;
          }
          void window.showErrorMessage(
            error instanceof Error
              ? error.message
              : "Could not edit this draft.",
          );
        }
      },
    );
  }

  const search = registerSearch(
    context,
    () => connected,
    lookup,
    () => data?.entities(),
    referenceUri,
  );
  const { rename, remove } = documentManagement(
    api,
    () => connected,
    save,
    search.show,
  );
  const duplicate = registerCreation(
    context,
    () => connected,
    select,
    async (home, ref, item) => {
      explorer(connected);
      await show(home, ref, item);
    },
  );
  const recordings = registerHistory(
    context,
    () => connected,
    reopenDraft,
    sourceUri,
  );
  context.subscriptions.push(
    definitions,
    registerAudit(
      () => connected,
      () => data,
      search,
    ),
    registerActionCompletion(lookup, dataFor),
    {
      dispose: () => {
        stopWatching?.();
        data?.platforms.dispose();
        data = undefined;
      },
    },
    command("openDocument", "all"),
    command("findUses", async (_doc, draft) => {
      if (!connected || connected.home !== draft.home)
        throw new Error("Connect to the home that owns this draft first.");
      await search.findUses(connected, draft.ref);
    }),
    command("renameDocument", rename),
    command("deleteDocument", remove),
    command("openAutomation", "automation"),
    command("openScript", "script"),
    command("openDashboard", "dashboard"),
    command("runHistory", recordings.history),
    registerEntityInvestigation(
      () => connected,
      () => data?.entities(),
      (uri) => lookup(uri)?.home,
      recordings.open,
    ),
    command("inspect", inspection.start),
    command("previewCard", inspection.preview),
    command("viewDashboard", dashboard("beside")),
    command("openDashboardExternal", dashboard("external")),
    command("copyDashboardLink", dashboard("copy")),
    command("duplicateDocument", duplicate),
    command("compareDocument", compare),
    command("resolveChanges", resolveChanges),
    command("validateDraft", validation.manual),
    command("saveDocument", save),
    command("reloadDocument", reload),
  );
  return (remote?: Remote) => {
    stopWatching?.();
    data?.platforms.dispose();
    inspection.stop();
    connected = remote;
    explorer(remote);
    data = remote && homeData(remote.client, remote.client.result.capabilities);
    sync.changeHome(remote);
    validation.refresh();
    updateTargets();
    stopWatching =
      remote &&
      data &&
      watchHome(remote.client, data, (type, event) => {
        if (connected !== remote) return;
        updateTargets(type, event);
        sync.refresh(type, event);
      });
    live.changeHome(remote);
    changeYamlHome(remote);
  };
}
