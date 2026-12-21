import { t } from "../../i18n.ts";
import { captureScene } from "./scene-capture-editor.ts";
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
  scene?: {
    lookup: DraftFiles["lookup"];
    members: (node: unknown) => string[] | undefined;
  },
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
        t(
          "The new {0} is in Local Drafts for {1}.",
          t(kind),
          remote?.home === home ? remote.name : homeHost(home),
        ),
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
      throw new Error(
        t("Update Spook and reconnect to create a {0}.", t(kind)),
      );
    let plan;
    if (fromBlueprint && kind !== "dashboard" && kind !== "scene") {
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

  context.subscriptions.push(
    commands.registerCommand(
      "spook.captureScene",
      async (node?: unknown, selection?: unknown[]) => {
        try {
          const remote = current() ?? (node ? undefined : await select());
          if (!remote || current() !== remote) return;
          const ids = new Set<string>();
          if (node && (node as ExplorerFolder).kind === "scene") {
            if ((node as ExplorerFolder).remote !== remote) return;
          } else if (node) {
            for (const item of selection?.includes(node) ? selection : [node]) {
              const members = scene?.members(item);
              if (!members) return;
              for (const id of members) ids.add(id);
            }
          }
          const plan = await captureScene(remote, current, ids, scene?.lookup);
          if (plan && current() === remote)
            await open(remote.home, "scene", plan, remote);
        } catch (error) {
          void window.showErrorMessage(
            error instanceof Error
              ? error.message
              : t("Could not capture scene."),
          );
        }
      },
    ),
  );

  for (const kind of ["automation", "script", "dashboard", "scene"] as const) {
    const command = newCommand(kind);
    const variants =
      kind === "dashboard" || kind === "scene"
        ? [command]
        : [command, command + "FromBlueprint"];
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
                : t("Could not create document."),
            );
          }
        }),
      );
    }
  }
  return async (doc: TextDocument, draft: Draft) => {
    if (!doc || doc.isClosed || !draft?.home)
      throw new Error(t("Open the draft again before duplicating it."));
    const remote = current();
    const plan = starter(draft.kind, {
      text: doc.getText(),
      name: draft.ref.id,
    });
    // The editor buffer belongs to its original home even while disconnected.
    await open(draft.home, draft.kind, plan, remote);
    if (current() === remote)
      window.setStatusBarMessage(
        t("Created a local copy for {0}.", homeHost(draft.home)),
        4000,
      );
  };
}

export function newCommand(kind: DocumentKind) {
  return "spook.new" + kind[0].toUpperCase() + kind.slice(1);
}
