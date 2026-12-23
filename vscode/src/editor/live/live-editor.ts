import { t } from "../../i18n.ts";
import { registerLinkedLive } from "./linked-live.ts";
import { conditionFeed } from "./condition-feed.ts";
import { conditionValues } from "./condition-rule.ts";
import {
  ColorThemeKind,
  commands,
  Selection,
  Range,
  ThemeColor,
  window,
  workspace,
  type DecorationOptions,
  type ExtensionContext,
  type TextDocument,
  Uri,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { Draft } from "../drafts/draft.ts";
import { display } from "../explore/inspection/attributes.ts";
import { cardMarkdown } from "../hover/hover-markdown.ts";
import { LiveDraft } from "./live-draft.ts";
import { liveFeedback, liveMarks } from "./live-marks.ts";

const verdictSource = () =>
  t("Evaluated by Home Assistant. No actions are run.");

const colors = {
  quiet: "descriptionForeground",
  flash: "editorInfo.foreground",
};

export function registerLiveEditor(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  resolve: Parameters<typeof registerLinkedLive>[2],
) {
  const conditionIcon = (name: "pass" | "fail") =>
    window.createTextEditorDecorationType({
      gutterIconPath: Uri.joinPath(
        context.extensionUri,
        "media",
        `${name}.svg`,
      ),
      gutterIconSize: "contain",
    });
  const pass = conditionIcon("pass");
  const fail = conditionIcon("fail");
  const annotations = window.createTextEditorDecorationType({});
  const flash = window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new ThemeColor("editor.findMatchHighlightBackground"),
  });
  // High contrast themes draw little or no background, so outline the
  // triggered block with the theme's own contrast border instead.
  const contrastFlash = window.createTextEditorDecorationType({
    isWholeLine: true,
    outlineColor: new ThemeColor("contrastActiveBorder"),
    outlineStyle: "dashed",
    outlineWidth: "1px",
  });
  type View = {
    live: LiveDraft;
    paused?: boolean;
    timer?: ReturnType<typeof setTimeout>;
  };
  const views = new Map<TextDocument, View>();
  let remote: Remote | undefined;
  const readings = conditionFeed(() => {
    for (const doc of views.keys()) paint(doc);
  });

  function followConditions() {
    const conditions = Array.from(views.values()).flatMap(({ live }) =>
      live.indicators.flatMap((item) => item.condition ?? []),
    );
    readings.follow(remote?.client, conditions);
  }
  function update(doc: TextDocument, live: LiveDraft) {
    live.update(doc.getText(), previews());
    followConditions();
  }

  const feedback = () =>
    liveFeedback(workspace.getConfiguration("spook.live").get("feedback"));
  const highContrast = () => {
    const theme = window.activeColorTheme.kind;
    return (
      theme === ColorThemeKind.HighContrast ||
      theme === ColorThemeKind.HighContrastLight
    );
  };

  async function showChecks() {
    const editor = window.activeTextEditor;
    if (!editor) return;
    const doc = editor.document;
    const version = doc.version;
    const view = views.get(doc);
    if (!view || view.timer || view.paused) {
      void window.showInformationMessage(
        t("Live checks aren’t ready for this document."),
      );
      return;
    }
    const values = readings.values();
    const rows = marksFor(doc, view)
      .lines.filter((mark) => mark.endLine < doc.lineCount)
      .sort((a, b) => a.line - b.line)
      .map((mark) => ({
        // Keep the verdict and its evidence together when detail is hidden.
        label: [
          t("Line {0} · {1}", mark.line + 1, display(mark.description, 300)),
          ...conditionValues(mark.condition, values).map(({ label, value }) =>
            display(t("{0} currently reads {1}", label, value), 300),
          ),
        ].join(" · "),
        detail:
          [mark.rule && display(mark.rule, 300), mark.icon && verdictSource()]
            .filter(Boolean)
            .join(" ") || undefined,
        line: mark.line,
      }));
    if (!rows.length) {
      // Explanatory notes without a subscription are also marked pending,
      // but have no inline text. Template previews aren't part of this list.
      const waiting = view.live.indicators.some(
        (item) =>
          item.kind !== "template" &&
          item.pending &&
          item.text &&
          item.endLine < doc.lineCount,
      );
      void window.showInformationMessage(
        waiting
          ? t("Waiting for live trigger or condition results.")
          : t("No live trigger or condition checks to show here."),
      );
      return;
    }
    const selected = await window.showQuickPick(rows, {
      title: t("Live checks · Snapshot"),
      placeHolder: t("Choose a trigger or condition to go to its YAML"),
      matchOnDetail: true,
    });
    if (
      !selected ||
      window.activeTextEditor !== editor ||
      doc.isClosed ||
      doc.version !== version ||
      view.paused ||
      views.get(doc) !== view
    )
      return;
    const target = doc.lineAt(selected.line).range;
    editor.selection = new Selection(target.start, target.end);
    editor.revealRange(target);

    // Without this, the focus stays in the view or status bar it started from.
    await commands.executeCommand("workbench.action.focusActiveEditorGroup");
  }

  function marksFor(doc: TextDocument, view: View | undefined) {
    const draft = lookup(doc.uri);
    const local = doc.isDirty || !!draft?.snapshot;
    return view && !view.timer && !view.paused
      ? liveMarks(view.live.indicators, {
          feedback: feedback(),
          local,
          file: doc.uri.scheme !== "spook",
          reduceMotion: workspace
            .getConfiguration("workbench")
            .get("reduceMotion"),
          highContrast: highContrast(),
        })
      : { lines: [], templates: [] };
  }

  function paint(doc: TextDocument) {
    const marks = marksFor(doc, views.get(doc));
    const local = doc.isDirty || !!lookup(doc.uri)?.snapshot;
    const contrast = highContrast();
    const conditions: Record<"pass" | "fail", DecorationOptions[]> = {
      pass: [],
      fail: [],
    };
    const labels: DecorationOptions[] = [];
    const highlights: DecorationOptions[] = [];
    for (const mark of marks.templates) {
      labels.push({
        range: new Range(doc.positionAt(mark.start), doc.positionAt(mark.end)),
        hoverMessage: cardMarkdown({
          kind: "template",
          title: local ? t("Draft template") : t("Template result"),
          value: mark.value,
        }),
      });
    }

    const values = readings.values();
    for (const mark of marks.lines) {
      if (mark.endLine >= doc.lineCount) continue;

      const range = doc.lineAt(mark.line).range;
      const hoverMessage = cardMarkdown({
        kind: mark.icon ?? mark.kind,
        title: mark.icon ? t("{0} now", mark.description) : mark.description,
        description: mark.rule,
        location: t("Line {0}", mark.line + 1),
        facts: mark.icon
          ? [
              ...conditionValues(mark.condition, values),
              {
                label: t("Live check"),
                value: verdictSource(),
              },
            ]
          : undefined,
      });
      const after = mark.label
        ? {
            contentText: mark.label,
            margin: "0 0 0 2em",
            color: new ThemeColor(colors[mark.color]),
          }
        : undefined;
      if (mark.icon) {
        // Keep one gutter glyph. A separate range gives the whole YAML block
        // a hover without repeating the glyph on each input line.
        labels.push({
          range: range.union(doc.lineAt(mark.endLine).range),
          hoverMessage,
        });
        conditions[mark.icon].push({
          range,
          renderOptions: after && { after },
        });
      } else {
        labels.push({ range, hoverMessage, renderOptions: { after } });
        if (mark.endLine > mark.line)
          labels.push({
            range: doc
              .lineAt(mark.line + 1)
              .range.union(doc.lineAt(mark.endLine).range),
            hoverMessage,
          });
      }
      if (mark.highlight)
        highlights.push({ range: range.union(doc.lineAt(mark.endLine).range) });
    }

    for (const editor of window.visibleTextEditors) {
      if (editor.document !== doc) continue;
      editor.setDecorations(pass, conditions.pass);
      editor.setDecorations(fail, conditions.fail);
      editor.setDecorations(annotations, labels);
      editor.setDecorations(contrast ? contrastFlash : flash, highlights);
      editor.setDecorations(contrast ? flash : contrastFlash, []);
    }
  }

  function detach(doc: TextDocument) {
    const view = views.get(doc);
    if (!view) return;
    clearTimeout(view.timer);
    view.live.dispose();
    views.delete(doc);
    paint(doc);
  }

  function remove(doc: TextDocument) {
    if (!views.has(doc)) return;
    detach(doc);
    followConditions();
  }

  const previews = () =>
    workspace.getConfiguration("spook.templates").get("preview", true);

  const files = registerLinkedLive(
    context,
    () => remote,
    resolve,
    (doc, section) => {
      if (!remote) return;
      const view: View = views.get(doc) ?? {
        live: new LiveDraft(remote.client, () => paint(doc)),
      };
      views.set(doc, view);
      view.paused = false;
      view.live.updateLinked(section, previews());
      followConditions();
    },
    remove,
    (doc) => {
      const view = views.get(doc);
      if (!view) return;
      view.paused = true;
      paint(doc);
    },
  );

  function sync() {
    const visible = new Set(
      window.visibleTextEditors.map((editor) => editor.document),
    );
    for (const doc of views.keys()) if (!visible.has(doc)) detach(doc);
    // Off means no subscriptions at all, not just hidden marks.
    if (!remote || feedback() === "off") {
      for (const doc of views.keys()) detach(doc);
      files.stop();
      followConditions();
      return;
    }
    files.autoStart();
    for (const doc of visible) {
      if (doc.uri.scheme !== "spook") {
        if (views.has(doc)) paint(doc);
        continue;
      }
      const draft = lookup(doc.uri);
      if (!draft || draft.kind === "dashboard" || draft.home !== remote.home) {
        detach(doc);
        continue;
      }
      if (views.has(doc)) {
        paint(doc);
        continue;
      }
      const live = new LiveDraft(remote.client, () => paint(doc));
      views.set(doc, { live });
      live.update(doc.getText(), previews());
    }
    followConditions();
  }

  function changeHome(next?: Remote) {
    for (const doc of views.keys()) detach(doc);
    files.stop();
    readings.follow(undefined, []);
    remote = next;
    sync();
  }

  context.subscriptions.push(
    commands.registerCommand("spook.showLiveChecks", showChecks),
    window.onDidChangeVisibleTextEditors(sync),
    workspace.onDidCloseTextDocument(remove),
    window.onDidChangeActiveColorTheme(() => {
      for (const doc of views.keys()) paint(doc);
    }),
    workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("spook.live.feedback") ||
        event.affectsConfiguration("workbench.reduceMotion")
      )
        sync();
      if (event.affectsConfiguration("spook.templates.preview")) {
        files.refresh();
        for (const [doc, view] of views)
          if (doc.uri.scheme === "spook") update(doc, view.live);
      }
    }),
    workspace.onDidSaveTextDocument((doc) => {
      if (views.has(doc)) paint(doc);
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      const view = views.get(document);
      if (!view || document.uri.scheme !== "spook" || !contentChanges.length)
        return;
      clearTimeout(view.timer);
      view.timer = setTimeout(() => {
        view.timer = undefined;
        update(document, view.live);
      }, 250);
      paint(document);
    }),
    { dispose: () => changeHome() },
    pass,
    fail,
    annotations,
    flash,
    contrastFlash,
  );
  return {
    changeHome,
    paint,
    refreshFiles: files.refresh,
    stopFiles: files.stop,
  };
}
