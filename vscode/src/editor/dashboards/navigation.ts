import {
  commands,
  type ExtensionContext,
  type FoldingRange,
  Selection,
  type TextDocument,
  TextEditorRevealType,
  window,
} from "vscode";

import { t } from "../../i18n.ts";
import type { ResolveSource } from "../completion/source.ts";
import {
  type DashboardPart,
  dashboardPartIndex,
  focusRanges,
  partAt,
} from "./dashboard-parts.ts";
import { chooseReference } from "./part-references.ts";
import { withoutIcons } from "./without-icons.ts";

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
    label: `$(${icons[part.kind]}) ${withoutIcons(part.name)}`,
    description: [
      withoutIcons(part.detail || t(part.kind)),
      t("Line {0}", line),
    ].join(" · "),
    detail: withoutIcons(
      [part.breadcrumb, part.search].filter(Boolean).join(" · "),
    ),
  };
}

export function registerDashboardNavigation(
  context: ExtensionContext,
  resolve: ResolveSource,
) {
  async function navigate(mode: "go" | "focus" | "references") {
    const focus = mode === "focus";
    const editor = window.activeTextEditor;
    if (!editor) return;
    const doc = editor.document;
    const version = doc.version;
    const cursor = editor.selection.active;
    const offset = doc.offsetAt(cursor);
    const source = await resolve(doc, offset);
    const current = () =>
      window.activeTextEditor === editor &&
      !doc.isClosed &&
      doc.version === version &&
      (!source || source.current());
    if (!current()) return;
    if (
      source?.kind !== "dashboard" ||
      source.start !== 0 ||
      source.text !== doc.getText()
    ) {
      void window.showInformationMessage(
        t(
          "Open a managed dashboard or a YAML dashboard declared in configuration.yaml.",
        ),
      );
      return;
    }
    const text = source.text;
    if (mode === "references") {
      const match = await chooseReference(doc, source, offset, current);
      if (!match || !current()) return;
      editor.selection = new Selection(
        doc.positionAt(match.start),
        doc.positionAt(match.end),
      );
      editor.revealRange(
        editor.selection,
        TextEditorRevealType.InCenterIfOutsideViewport,
      );
      return;
    }

    const { parts, generated } = dashboardPartIndex(text);
    let part = focus ? partAt(parts, text, offset) : undefined;
    const atCursor = !!part;

    if (!part) {
      const items = parts.map((item) => choice(item, doc));
      const picked = await window.showQuickPick(
        [
          ...items,
          {
            label: "$(unfold) " + t("Show entire dashboard"),
            part: undefined,
            detail: items.length
              ? undefined
              : generated
                ? t(
                    "Home Assistant generates the cards from a strategy at runtime.",
                  )
                : t(
                    "No dashboard parts found. Check the views list in this YAML.",
                  ),
          },
        ],
        {
          title: focus ? t("Focus Dashboard Part") : t("Go to Dashboard Part"),
          placeHolder: items.length
            ? t("Search by title, entity ID, action or navigation path")
            : t("No dashboard parts to navigate"),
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
    commands.registerCommand("spook.navigateDashboard", () => navigate("go")),
    commands.registerCommand("spook.focusDashboardCard", () =>
      navigate("focus"),
    ),
    commands.registerCommand("spook.showDashboardReferences", () =>
      navigate("references"),
    ),
  );
}
