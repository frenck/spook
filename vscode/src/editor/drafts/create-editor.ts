import { prepareBlueprint } from "../blueprints/create.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import { homeHost } from "../../connection/home.ts";
import {
  commands,
  Selection,
  Uri,
  window,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import { workspaceHome, relativePath } from "../workspace/home-workspace.ts";
import type { ExplorerFolder } from "../workspace/explorer-model.ts";
import type { Remote } from "../../connection/session.ts";
import {
  parseDraft,
  type Draft,
  type DocumentKind,
  type ManagedDocument,
  type DocumentRef,
} from "./draft.ts";
import {
  canCreate,
  createDocument,
  dashboardPath,
  newConfig,
} from "./create.ts";

export function registerCreation(
  context: ExtensionContext,
  current: () => Remote | undefined,
  select: () => Promise<Remote | undefined>,
  show: (
    home: string,
    ref: DocumentRef,
    item: ManagedDocument,
  ) => Promise<void>,
  openNew: DraftFiles["openNew"],
) {
  async function create(
    kind: DocumentKind,
    source?: { doc: TextDocument; draft: Draft },
    fromBlueprint = false,
  ) {
    const remote = current() ?? (source ? undefined : await select());
    if (!remote || (source && source.draft.home !== remote.home)) {
      if (source)
        throw new Error(
          "Connect to the home that owns this draft to duplicate it.",
        );
      return;
    }
    if (!canCreate(remote, kind))
      throw new Error(`Update Spook and reconnect to create a ${kind}.`);
    if (fromBlueprint && kind !== "dashboard") {
      const valid = () => current() === remote;
      const plan = await prepareBlueprint(remote, kind, valid);
      if (!plan || !valid()) return;
      const doc = await openNew(remote.home, kind, plan.text, plan.label);
      const cursor = doc.positionAt(plan.offset);
      await window.showTextDocument(doc, {
        preview: false,
        selection: new Selection(cursor, cursor),
      });
      return;
    }
    const host = homeHost(remote.home);
    const version = source?.doc.version;
    const config = source && parseDraft(source.doc.getText(), kind);
    const original =
      typeof config?.alias === "string" ? config.alias : source?.draft.ref.id;
    const title = `${source ? "Duplicate" : "New"} ${kind} · ${remote.name} (${host})`;
    const detail =
      kind === "dashboard"
        ? "Only administrators can access it. It stays out of the sidebar."
        : source && kind === "automation"
          ? "The copy starts off. Remove initial_state: false when ready."
          : "";
    const name = (
      await window.showInputBox({
        title,
        prompt: [
          source
            ? "Create a copy of the current YAML."
            : `Create a ${kind} in Home Assistant.`,
          detail,
        ]
          .join(" ")
          .trim(),
        placeHolder: kind === "dashboard" ? "Dashboard title" : "Name",
        value: original ? original + " copy" : undefined,
        validateInput: (value) =>
          value.trim() && !/\p{Cc}/u.test(value)
            ? undefined
            : "Enter a name on one line.",
      })
    )?.trim();
    if (!name) return;
    let path: string | undefined;
    if (kind === "dashboard") {
      path = await window.showInputBox({
        title,
        prompt: `Create “${name}” on ${host} at this URL path. ${detail}`,
        value: dashboardPath(name),
        validateInput: (value) =>
          /^[a-z0-9_-]+-[a-z0-9_-]+$/.test(value)
            ? undefined
            : "Use lowercase letters, digits or underscores with a hyphen between two parts.",
      });
      if (!path) return;
    }
    if (
      remote !== current() ||
      (source && (source.doc.isClosed || source.doc.version !== version))
    )
      throw new Error("The connection or draft changed. Creation cancelled.");
    await finish(remote, kind, name, newConfig(kind, name, config), path);
  }

  async function finish(
    remote: Remote,
    kind: DocumentKind,
    name: string,
    config: ManagedDocument["config"],
    path?: string,
  ) {
    const host = homeHost(remote.home);
    const created = await createDocument(remote, kind, name, config, path);
    if (remote !== current()) {
      void window.showInformationMessage(
        `Created “${name}” on ${host}. Reconnect there to open it.`,
      );
      return;
    }
    await show(remote.home, created.ref, created.item);
    window.setStatusBarMessage(
      `$(check) Created ${created.ref.id} on ${host}`,
      4000,
    );
  }

  for (const kind of ["automation", "script", "dashboard"] as const) {
    const command = newCommand(kind);
    const variants =
      kind === "dashboard" ? [command] : [command, command + "FromBlueprint"];
    for (const id of variants) {
      context.subscriptions.push(
        commands.registerCommand(id, async (folder?: ExplorerFolder | Uri) => {
          if (folder instanceof Uri) {
            const mounted = workspaceHome(context);
            if (
              !mounted ||
              current()?.home !== mounted.home ||
              relativePath(mounted, folder) !== "/" + kind + "s"
            )
              return;
          } else if (
            folder &&
            (folder.remote !== current() || folder.kind !== kind)
          )
            return;
          try {
            await create(kind, undefined, id !== command);
          } catch (error) {
            void window.showErrorMessage(
              error instanceof Error
                ? error.message
                : "Could not create document.",
            );
          }
        }),
      );
    }
  }
  return (doc: TextDocument, draft: Draft) =>
    create(draft.kind, { doc, draft });
}

export function newCommand(kind: DocumentKind) {
  return "spook.new" + kind[0].toUpperCase() + kind.slice(1);
}
