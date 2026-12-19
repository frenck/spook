import {
  commands,
  Selection,
  TextEditorRevealType,
  window,
  type ExtensionContext,
  type FoldingRange,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Draft } from "../drafts/draft.ts";
import {
  dashboardParts,
  focusRanges,
  partAt,
  type DashboardPart,
} from "./dashboard-parts.ts";

const icons = {
  view: "layout",
  section: "layout-panel",
  card: "symbol-object",
  badge: "tag",
};

function choice(part: DashboardPart, doc: TextDocument) {
  const line = doc.positionAt(part.start).line + 1;
  return {
    part,
    label: `$(${icons[part.kind]}) ${part.name.replaceAll("$(", "\\$(")}`,
    description: [part.detail || part.kind, `Line ${line}`].join(" · "),
    detail: part.breadcrumb.replaceAll("$(", "\\$("),
  };
}

export function registerDashboardNavigation(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
) {
  async function navigate(focus: boolean) {
    const editor = window.activeTextEditor;
    const doc = editor?.document;
    const draft = doc?.uri.scheme === "spook" && lookup(doc.uri);
    if (!editor || !doc || !draft || draft.kind !== "dashboard") {
      void window.showInformationMessage(
        "Open a managed Home Assistant dashboard first.",
      );
      return;
    }
    const version = doc.version;
    const current = () =>
      window.activeTextEditor === editor &&
      !doc.isClosed &&
      doc.version === version &&
      lookup(doc.uri) === draft;
    const text = doc.getText();
    const parts = dashboardParts(text);
    const cursor = editor.selection.active;
    let part = focus ? partAt(parts, text, doc.offsetAt(cursor)) : undefined;
    const atCursor = !!part;

    if (!part) {
      const items = parts.map((item) => choice(item, doc));
      const picked = await window.showQuickPick(
        [
          ...items,
          { label: "$(unfold) Show entire dashboard", part: undefined },
        ],
        {
          title: focus ? "Focus Dashboard Part" : "Go to Dashboard Part",
          placeHolder: "Search views, sections, cards and badges",
          matchOnDescription: true,
          matchOnDetail: true,
        },
      );
      if (!picked || !current()) return;
      if (!picked.part) {
        await commands.executeCommand("editor.unfoldAll");
        return;
      }
      part = picked.part;
    }

    const anchor = atCursor ? cursor : doc.positionAt(part.anchor);
    const ranges = await commands
      .executeCommand<FoldingRange[]>(
        "vscode.executeFoldingRangeProvider",
        doc.uri,
      )
      .then(
        (result) => result,
        () => undefined,
      );
    if (!current()) return;
    editor.selection = new Selection(anchor, anchor);
    if (ranges?.length) {
      const { fold, unfold } = focusRanges(
        ranges,
        doc.positionAt(part.start).line,
        doc.positionAt(part.end - 1).line,
      );
      if (unfold.length)
        await commands.executeCommand("editor.unfold", {
          selectionLines: unfold,
          levels: 1,
          direction: "down",
        });
      if (focus && fold.length && current())
        await commands.executeCommand("editor.fold", {
          selectionLines: fold,
          levels: 1,
          direction: "down",
        });
    } else {
      await commands.executeCommand("editor.unfold", {
        selectionLines: [anchor.line],
        direction: "up",
        levels: doc.lineCount,
      });
    }
    if (current())
      editor.revealRange(
        editor.selection,
        TextEditorRevealType.InCenterIfOutsideViewport,
      );
  }

  context.subscriptions.push(
    commands.registerCommand("spook.navigateDashboard", () => navigate(false)),
    commands.registerCommand("spook.focusDashboardCard", () => navigate(true)),
  );
}
