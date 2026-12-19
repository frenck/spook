import { prepareBlueprint } from "../blueprints/create.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import {
  commands,
  Selection,
  Uri,
  window,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import { workspaceHome, relativePath } from "../workspace/home-workspace.ts";
import type {
  ExplorerCategory,
  ExplorerFolder,
} from "../workspace/explorer-model.ts";
import { homeHost } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import type { Draft, DocumentKind, PendingCategory } from "./draft.ts";
import { canCreate } from "./create.ts";
import { starter } from "./starter.ts";

type Target = ExplorerFolder | ExplorerCategory | Uri;

export function registerCreation(
  context: ExtensionContext,
  current: () => Remote | undefined,
  select: () => Promise<Remote | undefined>,
  openNew: DraftFiles["openNew"],
) {
  async function open(
    home: string,
    kind: DocumentKind,
    plan: ReturnType<typeof starter>,
    remote: Remote | undefined,
    category?: PendingCategory,
  ) {
    const args = [home, kind, plan.text, plan.label] as const;
    const doc = category
      ? await openNew(...args, category)
      : await openNew(...args);
    if (current() !== remote) {
      void window.showInformationMessage(
        `The new ${kind} is in Local Drafts for ${remote?.home === home ? remote.name : homeHost(home)}.`,
      );
      return;
    }
    await window.showTextDocument(doc, {
      preview: false,
      selection: new Selection(
        doc.positionAt(plan.start),
        doc.positionAt(plan.end),
      ),
    });
  }

  async function create(
    kind: DocumentKind,
    fromBlueprint: boolean,
    category?: PendingCategory,
  ) {
    const remote = current() ?? (category ? undefined : await select());
    if (!remote || current() !== remote) return;
    if (!canCreate(remote, kind))
      throw new Error(`Update Spook and reconnect to create a ${kind}.`);
    let plan;
    if (fromBlueprint && kind !== "dashboard") {
      const picked = await prepareBlueprint(
        remote,
        kind,
        () => current() === remote,
      );
      if (!picked || current() !== remote) return;
      plan = { ...picked, start: picked.offset, end: picked.offset };
    } else plan = starter(kind);
    await open(remote.home, kind, plan, remote, category);
  }

  for (const kind of ["automation", "script", "dashboard"] as const) {
    const command = newCommand(kind);
    const variants =
      kind === "dashboard" ? [command] : [command, command + "FromBlueprint"];
    for (const id of variants) {
      context.subscriptions.push(
        commands.registerCommand(id, async (folder?: Target) => {
          let category: PendingCategory | undefined;
          if (folder instanceof Uri) {
            const mounted = workspaceHome(context);
            if (
              !mounted ||
              current()?.home !== mounted.home ||
              relativePath(mounted, folder) !== "/" + kind + "s"
            )
              return;
          } else if (folder) {
            const remote = current();
            if (!remote || folder.remote !== remote) return;
            if (folder.kind === "category") {
              if (
                kind === "dashboard" ||
                folder.scope !== kind ||
                !remote.client.result.capabilities.includes(
                  "editor.change_category",
                )
              )
                return;
              category = { id: folder.id, name: folder.label };
            } else if (folder.kind !== kind) return;
          }
          try {
            await create(kind, id !== command, category);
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
  return async (doc: TextDocument, draft: Draft) => {
    if (!doc || doc.isClosed || !draft?.home)
      throw new Error("Open the draft again before duplicating it.");
    const remote = current();
    const plan = starter(draft.kind, {
      text: doc.getText(),
      name: draft.ref.id,
    });
    // The editor buffer belongs to its original home even while disconnected.
    await open(draft.home, draft.kind, plan, remote);
    if (current() === remote)
      window.setStatusBarMessage(
        `Created a local copy for ${homeHost(draft.home)}.`,
        4000,
      );
  };
}

export function newCommand(kind: DocumentKind) {
  return "spook.new" + kind[0].toUpperCase() + kind.slice(1);
}
