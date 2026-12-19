import {
  commands,
  EventEmitter,
  ThemeIcon,
  TreeItem,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";
import type { ResolveSource } from "../completion/source.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { entityTree } from "../explore/tree/entity-tree.ts";
import { matchesInspection } from "../templates/inspection-target.ts";
import { decodedTemplate, selectedTemplate } from "../templates/decoded.ts";

type Entities = ReturnType<typeof entityTree>;
type Template = {
  template: string;
  result?: string;
  cancel?: () => void;
};
type Row = ReturnType<Entities["watchPins"]>[number] | Template;

export function registerWatch(
  context: ExtensionContext,
  current: () => Remote | undefined,
  tree: Entities,
  resolve: ResolveSource,
) {
  const changes = new EventEmitter<void>();
  const templates = new Set<Template>();
  let active: Remote | undefined;
  const view = window.createTreeView<Row>("spook.watch", {
    treeDataProvider: {
      onDidChangeTreeData: changes.event,
      getChildren: (row) => (row ? [] : [...tree.watchPins(), ...templates]),
      async getTreeItem(row) {
        if ("template" in row) {
          if (!templates.has(row)) return new TreeItem("Disconnected");
          const item = new TreeItem(display(row.template));
          item.description = row.result ?? "Connecting…";
          item.iconPath = new ThemeIcon("code");
          item.contextValue = "spook.watchPin";
          return item;
        }
        const item = await tree.watchItem(row);
        if (!tree.selected(row)) return new TreeItem("Disconnected");
        item.contextValue = "spook.watchPin";
        if (tree.watched.status() !== "live")
          item.description = tree.watched.status();
        return item;
      },
    },
  });

  function redraw() {
    const status = tree.watched.ids().length
      ? tree.watched.status()
      : undefined;
    view.description = [active?.name, status].filter(Boolean).join(" · ");
    view.message =
      active && !status && !templates.size
        ? "Toggle an entity watch or watch a template in the editor."
        : undefined;
    changes.fire();
  }

  function start(row: Template) {
    const remote = active;
    if (!remote || !view.visible || !workspace.isTrusted || row.cancel) return;
    let stop: (() => void) | undefined;
    const cancel = () => {
      row.cancel = undefined;
      row.result = undefined;
      stop?.();
    };
    row.cancel = cancel;
    const valid = () => row.cancel === cancel && current() === remote;
    function receive(event: unknown) {
      if (!valid()) return;
      row.result =
        mapping(event) &&
        !("error" in event) &&
        !("template_errors" in event) &&
        ["string", "boolean", "number"].includes(typeof event.result)
          ? display(String(event.result), 100) || "(empty)"
          : "Unavailable";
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

  function visibility() {
    tree.watchVisible(view.visible);
    for (const row of templates) {
      if (view.visible) start(row);
      else row.cancel?.();
    }
    redraw();
  }

  async function addTemplate(guard?: unknown) {
    const editor = window.activeTextEditor;
    const remote = active;
    if (!remote || remote !== current() || !workspace.isTrusted) return;
    if (!editor || /(?:^|\/)secrets\.ya?ml$/i.test(editor.document.uri.path)) {
      void window.showInformationMessage(
        "Open a template in a managed document or linked configuration file.",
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
        "Connect to the home linked to this document.",
      );
      return;
    }
    const offset = startOffset - source.start;
    const end = endOffset - source.start;
    const text = selection.isEmpty
      ? decodedTemplate(source.text, offset)?.value
      : selectedTemplate(source.text, offset, end);
    if (!text || text.length > 4096 || /!secret\b/i.test(text)) {
      void window.showInformationMessage(
        "Select a template or place the cursor inside one. Watch accepts up to 4096 characters without secrets.",
      );
      return;
    }
    if (![...templates].some((row) => row.template === text)) {
      if (templates.size >= 10) {
        void window.showInformationMessage(
          "Remove a template before watching more than 10.",
        );
        return;
      }
      const choice = await window.showInformationMessage(
        "Send this template to " +
          display(remote.name) +
          " while Watch is visible?",
        {
          modal: true,
          detail:
            (selection.isEmpty ? "Watch uses the entire YAML value. " : "") +
            "The template stays in memory until you remove it or disconnect.",
        },
        "Watch",
      );
      if (
        choice !== "Watch" ||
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

  async function remove(row?: Row) {
    const remote = active;
    if (!row || typeof row !== "object" || !remote || current() !== remote)
      return;
    if ("template" in row) {
      if (!templates.delete(row)) return;
      row.cancel?.();
      redraw();
      return;
    }
    const id = tree.selected(row);
    if (!id || !tree.watchPins().includes(row)) return;
    try {
      await tree.watched.toggle(id, true);
    } catch {
      if (remote === current())
        void window.showErrorMessage("Could not remove this watch.");
    }
  }

  function clear() {
    active = undefined;
    for (const row of templates) row.cancel?.();
    templates.clear();
  }

  context.subscriptions.push(
    view,
    changes,
    tree.watchChanges(redraw),
    view.onDidChangeVisibility(visibility),
    commands.registerCommand("spook.watchTemplate", addTemplate),
    commands.registerCommand("spook.removeWatch", remove),
    { dispose: clear },
  );
  return {
    update(remote?: Remote) {
      if (active !== remote) clear();
      active = remote;
      visibility();
    },
  };
}
