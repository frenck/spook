import {
  commands,
  EventEmitter,
  type ExtensionContext,
  TreeItem,
  type TreeView,
  window,
  workspace,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { sidebarVoice, tellAway } from "../away-notice.ts";
import type { ResolveSource } from "../completion/source.ts";
import type { EntityTree } from "../explore/tree/entity-tree.ts";
import { focusedTreeItem } from "../focused-tree-item.ts";
import { matchesInspection } from "../templates/inspection-target.ts";
import { mayWatch, templateAtCursor } from "./choose-template.ts";
import { limit, plainName } from "./storage.ts";
import { finishEntityItem, templateItem } from "./watch-items.ts";
import { type Template, WatchedTemplates } from "./watched-templates.ts";

type EntityRow = ReturnType<EntityTree["watchPins"]>[number];
type Row = EntityRow | Template;

const troubles = {
  read: t(
    "Your template watches could not be read. What you add now lasts until you close this window.",
  ),
  store: t(
    "VS Code could not store your template watches. Changes last until you close this window.",
  ),
};

// The view Watch: the entities that are pinned, and after them the templates.
export function registerWatch(
  context: ExtensionContext,
  current: () => Remote | undefined,
  tree: EntityTree,
  resolve: ResolveSource,
  hasFolders: () => boolean,
) {
  const changes = new EventEmitter<Row[] | undefined>();
  const templates = new WatchedTemplates(context.secrets, {
    current,
    visible: () => view.visible,
    updated: renew,
    changed: redraw,
  });
  let active: Remote | undefined;
  let away: Away | undefined;
  // The rows VS Code asked for last.
  let shown: Row[] = [];

  const view: TreeView<Row> = window.createTreeView<Row>("spook.watch", {
    treeDataProvider: {
      onDidChangeTreeData: changes.event,
      getParent: () => undefined,
      getChildren: (row) => (row ? [] : (shown = listed())),
      getTreeItem: (row) =>
        "template" in row ? templateRow(row) : entityRow(row),
    },
  });
  const voice = sidebarVoice(view, 2, () => listed().length > 0);

  function listed(): Row[] {
    return [...tree.watchPins(), ...templates.rows];
  }

  function templateRow(row: Template) {
    if (!templates.rows.has(row)) return new TreeItem(t("Disconnected"));
    return templateItem(row, {
      foreign: templates.foreign(row),
      away: !!away,
      position: [...templates.rows].indexOf(row) + 1,
    });
  }

  async function entityRow(row: EntityRow) {
    const linked = workspace.isTrusted && hasFolders();
    const item = await tree.watchItem(row, linked);
    const id = tree.selected(row);
    if (!id || !active || !reachable(active))
      return new TreeItem(t("Disconnected"));
    return finishEntityItem(item, id, {
      definition: definitionOf(active, id, item.contextValue),
      reason: unreadable(id),
    });
  }

  // Where Open Definition goes, when this row can offer it.
  function definitionOf(remote: Remote, id: string, contextValue?: string) {
    const domain = id.split(".")[0];
    if (
      contextValue === "spook.watched.managed" &&
      (domain === "automation" || domain === "script") &&
      can(remote, `${domain}.open`)
    )
      return "managed";
    if (
      contextValue === "spook.watched.yaml" &&
      workspace.isTrusted &&
      hasFolders()
    )
      return "yaml";
  }

  function unreadable(id: string) {
    const status = tree.watched.status();
    // A watch that was added while the home is away has no state yet.
    if (status === "past")
      return tree.watched.states().has(id) ? undefined : t("Disconnected");
    return status === "live" ? undefined : t(status);
  }

  // Renew only the rows when none came or went. VS Code forgets all of them
  // while it renews the whole list, and Remove chosen right then has no row.
  function renew() {
    const rows = listed();
    const same =
      rows.length > 0 &&
      rows.length === shown.length &&
      rows.every((row, i) => row === shown[i]);
    changes.fire(same ? rows : undefined);
  }

  // Watches are kept here, so most changes do not need the home.
  function reachable(remote: Remote) {
    return !!away || remote === current();
  }

  function redraw() {
    const status = tree.watched.ids().length
      ? tree.watched.status()
      : undefined;
    view.description = [active?.name, status && status !== "past" && t(status)]
      .filter(Boolean)
      .join(" · ");
    voice.say(message(!!status || templates.rows.size > 0));
    renew();
  }

  function message(hasRows: boolean) {
    if (templates.trouble) return troubles[templates.trouble];
    if (active && !hasRows)
      return t(
        "Right-click an automation or script and choose Add to Watch, or watch an entity or template from the editor.",
      );
  }

  // VS Code gives a command whatever row it still had.
  function isRow(row: unknown): row is Row {
    return !!row && typeof row === "object";
  }

  function eligible(row: unknown): row is Template {
    return (
      isRow(row) &&
      "template" in row &&
      templates.rows.has(row) &&
      !!active &&
      reachable(active) &&
      workspace.isTrusted
    );
  }

  async function rename(row: Template) {
    const here = templates.visiting();
    const previous = row.name;
    const answer = await window.showInputBox({
      title: t("Rename Template Watch"),
      value: previous,
      prompt: t("Leave this empty to show the template instead."),
      placeHolder: t("Hallway lights"),
      validateInput: (value) =>
        value.trim() && !plainName(value)
          ? t("Enter a plain name of up to 64 characters.")
          : undefined,
    });
    if (answer === undefined || !here()) return;
    const name = answer.trim();
    if (name === (previous ?? "")) return;

    const { found, renamedElsewhere } = await templates.rename(
      row,
      previous,
      name,
    );
    if (!here()) return;
    if (!found)
      void window.showInformationMessage(
        t("This template watch was removed elsewhere."),
      );
    else if (renamedElsewhere)
      void window.showInformationMessage(
        t(
          "This template watch was renamed elsewhere. Review its new name and try again.",
        ),
      );
  }

  async function renameSelected(row?: Row) {
    const item = row ?? (await focusedTreeItem(view));
    if (!item || !workspace.isTrusted) return;
    if ("template" in item) {
      if (eligible(item)) await rename(item);
    } else if (tree.selected(item)) {
      await commands.executeCommand("spook.renameRegistryItem", item);
    }
  }

  async function resume(row?: Row) {
    if (eligible(row) && templates.held(row)) await templates.resume(row);
  }

  async function pause(row?: Row) {
    if (eligible(row) && !templates.held(row)) await templates.pause(row);
  }

  function visibility() {
    tree.watchVisible(view.visible);
    if (view.visible && active && !away && workspace.isTrusted)
      void templates.load(active);
    templates.followAll();
    redraw();
  }

  async function addTemplate(guard?: unknown) {
    const editor = window.activeTextEditor;
    const remote = active;
    if (away) return tellAway(away);
    if (!remote || remote !== current() || !workspace.isTrusted) return;
    if (!editor || /(?:^|\/)secrets\.ya?ml$/i.test(editor.document.uri.path)) {
      void window.showInformationMessage(
        t(
          "Open a template in an item from Home or a linked configuration file.",
        ),
      );
      return;
    }
    if (editor.document.isClosed || !matchesInspection(editor, guard)) return;
    const found = await templateAtCursor(
      editor,
      resolve,
      () => active === remote && remote === current(),
    );
    if (!found) return;

    const { template, valid, whole } = found;
    // The home can be gone already, and then its list has to stay out.
    if (!valid()) return;
    await templates.load(remote);
    if (!valid()) return;
    const existing = templates.find(template);
    if (existing) await resume(existing);
    else {
      if (templates.rows.size >= limit) return tellFull();
      if (!(await mayWatch(remote, whole)) || !valid()) return;
      if (!(await templates.add(template, remote.account))) return tellFull();
    }
    await commands.executeCommand("spook.watch.focus");
  }

  function tellFull() {
    void window.showInformationMessage(
      t("Remove a template before watching more than 10."),
    );
  }

  async function move(row: Row | undefined, direction: -1 | 1) {
    const remote = active;
    if (!remote || !reachable(remote) || !workspace.isTrusted || !isRow(row))
      return;
    try {
      if ("template" in row) {
        if (eligible(row)) await templates.move(row, direction);
        return;
      }
      const id = tree.selected(row);
      if (id && tree.watchPins().includes(row))
        await tree.watched.move(id, direction);
    } catch {
      if (active === remote && current() === remote)
        void window.showErrorMessage(
          t(
            "Could not move this watch. Check the current order and try again.",
          ),
        );
    }
  }

  async function remove(row?: Row) {
    const remote = active;
    if (!isRow(row) || !remote || !reachable(remote)) return;
    if ("template" in row) {
      if (eligible(row)) await templates.remove(row);
      return;
    }
    const id = tree.selected(row);
    if (!id || !tree.watchPins().includes(row)) return;
    try {
      await tree.watched.toggle(id, true);
    } catch {
      if (remote === current())
        void window.showErrorMessage(t("Could not remove this watch."));
    }
  }

  function refreshLinks() {
    if (view.visible && tree.watchPins().length) renew();
  }

  context.subscriptions.push(
    workspace.onDidChangeWorkspaceFolders(refreshLinks),
    view,
    voice,
    changes,
    tree.watchChanges(redraw),
    view.onDidChangeVisibility(visibility),
    workspace.onDidGrantWorkspaceTrust(visibility),
    templates.onStored(() => templates.reread()),
    commands.registerCommand("spook.watchTemplate", addTemplate),
    commands.registerCommand("spook.renameWatchTemplate", renameSelected),
    commands.registerCommand("spook.pauseWatchTemplate", pause),
    commands.registerCommand("spook.resumeWatchTemplate", resume),
    commands.registerCommand("spook.moveWatchUp", (row?: Row) => move(row, -1)),
    commands.registerCommand("spook.moveWatchDown", (row?: Row) =>
      move(row, 1),
    ),
    commands.registerCommand("spook.removeWatch", remove),
    {
      dispose() {
        active = away = undefined;
        templates.clear();
      },
    },
  );
  return {
    refreshLinks,
    update(remote?: Remote, lost?: Away) {
      if (lost && active?.home === lost.home) {
        away = lost;
        templates.lose();
        redraw();
        return;
      }

      active = remote;
      away = undefined;
      templates.connect(remote);
      visibility();
    },
  };
}
