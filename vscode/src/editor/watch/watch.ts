import { t } from "../../i18n.ts";
import {
  commands,
  EventEmitter,
  ThemeIcon,
  TreeItem,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import { wasState, type Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { sidebarVoice, tellAway } from "../away-notice.ts";
import { focusedTreeItem } from "../focused-tree-item.ts";
import { accessible } from "../accessibility.ts";
import { templatePins } from "./storage.ts";
import { watchResult } from "./result.ts";
import type { ResolveSource } from "../completion/source.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { entityTree } from "../explore/tree/entity-tree.ts";
import { matchesInspection } from "../templates/inspection-target.ts";
import {
  decodedTemplate,
  selectedTemplate,
  templateText,
} from "../templates/decoded.ts";

type Entities = ReturnType<typeof entityTree>;
type Template = {
  template: string;
  name?: string;
  saving?: boolean;
  paused?: boolean;
  result?: ReturnType<typeof watchResult>;
  // This result is from before a lost connection.
  past?: boolean;
  cancel?: () => void;
};
type Row = ReturnType<Entities["watchPins"]>[number] | Template;

export function registerWatch(
  context: ExtensionContext,
  current: () => Remote | undefined,
  tree: Entities,
  resolve: ResolveSource,
  hasFolders: () => boolean = () => false,
) {
  const changes = new EventEmitter<void>();
  const templates = new Set<Template>();
  const pins = templatePins(context.secrets);
  let active: Remote | undefined;
  let away: Away | undefined;
  let loaded: Promise<void> | undefined;
  let loadFailed = false;
  function savedTemplates() {
    return [...templates].filter((row) => row.name);
  }
  function temporaryTemplates() {
    return [...templates].filter((row) => !row.name);
  }

  const view = window.createTreeView<Row>("spook.watch", {
    treeDataProvider: {
      onDidChangeTreeData: changes.event,
      getParent: () => undefined,
      getChildren: (row) =>
        row
          ? []
          : [...tree.watchPins(), ...savedTemplates(), ...temporaryTemplates()],
      async getTreeItem(row) {
        if ("template" in row) {
          if (!templates.has(row)) return new TreeItem(t("Disconnected"));
          const item = new TreeItem(row.name ?? display(row.template));
          item.description = row.paused
            ? t("Paused")
            : row.result
              ? wasState(row.result.description, !!row.past)
              : away
                ? t("paused")
                : t("Connecting…");
          item.tooltip = row.paused
            ? t("Resume to send this template to Home Assistant.")
            : row.result?.tooltip;
          item.iconPath = new ThemeIcon(
            row.paused ? "debug-pause" : row.name ? "pinned" : "code",
          );
          item.contextValue = row.paused
            ? "spook.watchPaused"
            : row.name
              ? "spook.watchSaved"
              : "spook.watchTemplate";
          // Unnamed rows display source. Announce their position instead,
          // and only the visible summary, never the detailed result tooltip.
          item.accessibilityInformation = accessible(
            row.name
              ? row.name + ", saved template"
              : t(
                  "Temporary template {0}",
                  temporaryTemplates().indexOf(row) + 1,
                ),
            /\{[{%#]/.test(item.description)
              ? t("Rendered text")
              : item.description,
            workspace.isTrusted &&
              (row.paused
                ? t("Resume Template Watch")
                : row.name
                  ? t("Pause Template Watch")
                  : t("Save Template Watch")),
          );
          return item;
        }
        const item = await tree.watchItem(
          row,
          workspace.isTrusted && hasFolders(),
        );
        const id = tree.selected(row);
        if (!id || !active || !reachable(active))
          return new TreeItem(t("Disconnected"));
        const domain = id.split(".")[0];
        item.contextValue =
          item.contextValue === "spook.watched.managed" &&
          active.client.result.capabilities.includes(domain + ".open")
            ? "spook.watchPin.managed"
            : item.contextValue === "spook.watched.yaml" &&
                workspace.isTrusted &&
                hasFolders()
              ? "spook.watchPin.yaml"
              : "spook.watchPin";
        const { states } = tree.watched;
        let status = tree.watched.status();
        // A watch that was added while the home is away has no state yet.
        if (status === "past" && !states().has(id)) status = "paused";
        const readable = status === "live" || status === "past";
        if (!readable) item.description = t(status);
        const name =
          typeof item.label === "string" ? item.label : item.label?.label;
        item.accessibilityInformation = accessible(
          readable
            ? item.accessibilityInformation?.label
            : accessible(name, name !== id && id, t(status)).label,
          item.command?.title,
          item.contextValue !== "spook.watchPin" && "Open Definition",
        );
        return item;
      },
    },
  });

  const voice = sidebarVoice(
    view,
    2,
    () => templates.size > 0 || tree.watchPins().length > 0,
  );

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
    voice.say(
      loadFailed
        ? t("Saved template watches could not be read. Reconnect to try again.")
        : active && !status && !templates.size
          ? t(
              "Right-click an automation or script and choose Add to Watch, or watch an entity or template from the editor.",
            )
          : undefined,
    );
    changes.fire();
  }

  function start(row: Template) {
    const remote = active;
    if (
      row.paused ||
      away ||
      !remote ||
      !view.visible ||
      !workspace.isTrusted ||
      row.cancel
    )
      return;
    let stop: (() => void) | undefined;
    const cancel = () => {
      row.cancel = undefined;
      row.result = undefined;
      row.past = false;
      stop?.();
    };
    row.cancel = cancel;
    const valid = () => row.cancel === cancel && current() === remote;
    function receive(event: unknown) {
      if (!valid()) return;
      row.result = watchResult(event);
      row.past = false;
      changes.fire();
    }
    void remote.client
      .subscribe(
        "render_template",
        {
          template: row.template,
          strict: true,
          report_errors: true,
          timeout: 1,
        },
        receive,
      )
      .then(
        (unsubscribe) => {
          if (valid()) stop = unsubscribe;
          else unsubscribe();
        },
        () => receive(null),
      );
  }

  function restore(remote: Remote) {
    return (loaded ??= pins
      .list(remote.home)
      .then((saved) => {
        if (active !== remote || current() !== remote) return;
        for (const pin of saved) templates.add({ ...pin, paused: true });
        redraw();
      })
      .catch(() => {
        if (active !== remote || current() !== remote) return;
        loadFailed = true;
        redraw();
      }));
  }

  function eligible(row?: Row): row is Template {
    return (
      !!row &&
      typeof row === "object" &&
      "template" in row &&
      templates.has(row) &&
      !!active &&
      reachable(active) &&
      workspace.isTrusted
    );
  }

  function syncPin(row: Template, saved?: string, expected?: string) {
    if (!eligible(row)) return;
    if (saved) {
      // Newly saved expressions are appended in secret storage.
      if (!row.name) {
        templates.delete(row);
        templates.add(row);
      }
      row.name = saved;
    } else {
      templates.delete(row);
      row.cancel?.();
    }
    redraw();
    if (saved !== expected)
      void window.showInformationMessage(
        saved
          ? t(
              "This template watch was renamed elsewhere. Review its new name and try again.",
            )
          : t("This template watch was removed elsewhere."),
      );
  }

  async function pin(row?: Row) {
    if (!eligible(row) || !active) return;
    const remote = active;
    const previous = row.name;
    const name = await window.showInputBox({
      title: previous ? t("Rename Template Watch") : t("Save Template Watch"),
      value: previous,
      prompt: t(
        "Save this name and expression in VS Code secret storage for {0}. It will reopen paused.",
        display(remote.name),
      ),
      placeHolder: t("Hallway lights"),
      validateInput: (value) =>
        !value.trim() ||
        value.trim().length > 64 ||
        /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|\$\(/u.test(value)
          ? t("Enter a plain name of up to 64 characters.")
          : undefined,
    });
    if (!name?.trim() || !eligible(row) || row.saving || row.name !== previous)
      return;
    row.saving = true;
    try {
      const saved = await pins.save(
        remote.home,
        { name, template: row.template },
        previous,
      );
      syncPin(row, saved, name.trim());
    } catch {
      if (eligible(row))
        void window.showErrorMessage(t("Could not save this template watch."));
    } finally {
      row.saving = false;
    }
  }

  async function resume(row?: Row) {
    if (!eligible(row) || !row.paused || !active) return;
    if (away) return tellAway(away);
    const choice = await window.showInformationMessage(
      t("Resume “{0}” on {1}?", row.name ?? "", display(active.name)),
      {
        modal: true,
        detail:
          t("This expression will be sent while Watch is visible.") +
          "\n\n" +
          row.template,
      },
      t("Resume"),
    );
    if (!choice || !eligible(row) || !row.paused) return;
    row.paused = false;
    start(row);
    redraw();
  }

  function pause(row?: Row) {
    if (!eligible(row) || !row.name) return;
    row.paused = true;
    row.cancel?.();
    row.result = undefined;
    redraw();
  }

  function visibility() {
    tree.watchVisible(view.visible);
    if (view.visible && active && !away && workspace.isTrusted)
      void restore(active);
    for (const row of templates) {
      if (view.visible) start(row);
      else row.cancel?.();
    }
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
          "Open a template in a managed document or linked configuration file.",
        ),
      );
      return;
    }
    const { document, selection } = editor;
    const startOffset = document.offsetAt(selection.start);
    const endOffset = document.offsetAt(selection.end);
    const version = document.version;
    if (document.isClosed || !matchesInspection(editor, guard)) return;
    const source = await resolve(document, startOffset);
    const valid = () =>
      active === remote &&
      remote === current() &&
      workspace.isTrusted &&
      !document.isClosed &&
      document.version === version &&
      editor.document === document &&
      (!source || source.current()) &&
      window.activeTextEditor === editor &&
      selection.isEqual(editor.selection);
    if (!valid()) return;
    if (!source?.data) {
      void window.showInformationMessage(
        t("Connect to the home linked to this document."),
      );
      return;
    }
    const offset = startOffset - source.start;
    const end = endOffset - source.start;
    const yaml = templateText(source, document);
    const text = selection.isEmpty
      ? decodedTemplate(yaml, offset)?.value
      : selectedTemplate(yaml, offset, end);
    if (!text || text.length > 4096 || /!secret\b/i.test(text)) {
      void window.showInformationMessage(
        t(
          "Select a template or place the cursor inside one. Watch accepts up to 4096 characters without secrets.",
        ),
      );
      return;
    }
    await restore(remote);
    if (!valid()) return;
    const existing = [...templates].find((row) => row.template === text);
    if (existing?.paused) await resume(existing);
    if (!existing) {
      if (templates.size >= 10) {
        void window.showInformationMessage(
          t("Remove a template before watching more than 10."),
        );
        return;
      }
      const choice = await window.showInformationMessage(
        t(
          "Send this template to {0} while Watch is visible?",
          display(remote.name),
        ),
        {
          modal: true,
          detail:
            (selection.isEmpty
              ? t("Watch uses the entire YAML value.") + " "
              : "") +
            t(
              "The template stays in memory until you remove it or disconnect.",
            ),
        },
        t("Watch"),
      );
      if (
        !choice ||
        !valid() ||
        templates.size >= 10 ||
        [...templates].some((row) => row.template === text)
      )
        return;
      const row = { template: text };
      templates.add(row);
      start(row);
      redraw();
    }
    await commands.executeCommand("spook.watch.focus");
  }

  async function move(row: Row | undefined, direction: -1 | 1) {
    const remote = active;
    if (
      !remote ||
      !reachable(remote) ||
      !workspace.isTrusted ||
      !row ||
      typeof row !== "object"
    )
      return;
    try {
      if (!("template" in row)) {
        const id = tree.selected(row);
        if (id && tree.watchPins().includes(row))
          await tree.watched.move(id, direction);
        return;
      }
      if (!eligible(row) || !row.name) return;
      const saved = savedTemplates();
      const index = saved.indexOf(row);
      const next = index + direction;
      if (!saved[next] || saved.some((item) => item.saving)) return;
      row.saving = true;
      try {
        const moved = await pins.move(
          remote.home,
          row.template,
          direction,
          saved.map((item) => item.template),
        );
        if (active !== remote || !eligible(row)) return;
        if (!moved) {
          void window.showInformationMessage(
            t(
              "Saved watches changed in another window. Reconnect to refresh Watch.",
            ),
          );
          return;
        }
        // Keep live subscriptions and paused rows attached to the same objects.
        const neighbor = saved[next];
        if (!templates.has(neighbor)) return;
        const rows = [...templates];
        const from = rows.indexOf(row);
        const to = rows.indexOf(neighbor);
        [rows[from], rows[to]] = [neighbor, row];
        templates.clear();
        for (const item of rows) templates.add(item);
        redraw();
      } finally {
        row.saving = false;
      }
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
    if (!row || typeof row !== "object" || !remote || !reachable(remote))
      return;
    if ("template" in row) {
      if (!eligible(row) || row.saving) return;
      if (!row.name) return syncPin(row);
      row.saving = true;
      try {
        const saved = await pins.remove(remote.home, {
          name: row.name,
          template: row.template,
        });
        syncPin(row, saved);
      } catch {
        if (eligible(row))
          void window.showErrorMessage(
            t("Could not remove this saved template watch."),
          );
      } finally {
        row.saving = false;
      }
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

  function clear() {
    active = away = undefined;
    loaded = undefined;
    loadFailed = false;
    for (const row of templates) row.cancel?.();
    templates.clear();
  }

  function refreshLinks() {
    if (view.visible && tree.watchPins().length) changes.fire();
  }

  context.subscriptions.push(
    workspace.onDidChangeWorkspaceFolders(refreshLinks),
    view,
    voice,
    changes,
    tree.watchChanges(redraw),
    view.onDidChangeVisibility(visibility),
    commands.registerCommand("spook.watchTemplate", addTemplate),
    commands.registerCommand("spook.pinWatchTemplate", pin),
    commands.registerCommand("spook.renameWatchTemplate", async (row?: Row) => {
      const item = row ?? (await focusedTreeItem(view));
      if (!item || !workspace.isTrusted) return;
      if ("template" in item) {
        if (eligible(item) && item.name) await pin(item);
      } else if (tree.selected(item)) {
        await commands.executeCommand("spook.renameRegistryItem", item);
      }
    }),
    commands.registerCommand("spook.pauseWatchTemplate", pause),
    commands.registerCommand("spook.resumeWatchTemplate", resume),
    commands.registerCommand("spook.moveWatchUp", (row?: Row) => move(row, -1)),
    commands.registerCommand("spook.moveWatchDown", (row?: Row) =>
      move(row, 1),
    ),
    commands.registerCommand("spook.removeWatch", remove),
    { dispose: clear },
  );
  return {
    refreshLinks,
    update(remote?: Remote, lost?: Away) {
      if (lost && active?.home === lost.home) {
        away = lost;
        for (const row of templates) {
          // Its subscription ended with the connection.
          row.cancel = undefined;
          row.past = !!row.result;
        }
        redraw();
        return;
      }

      if (active?.home !== remote?.home) clear();
      else if (loadFailed) {
        loaded = undefined;
        loadFailed = false;
      }
      if (active !== remote)
        for (const row of templates) row.cancel = undefined;
      active = remote;
      away = undefined;
      visibility();
    },
  };
}
