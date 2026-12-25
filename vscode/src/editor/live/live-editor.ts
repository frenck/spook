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
  type TextEditor,
  type TextEditorDecorationType,
  Uri,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { Draft } from "../drafts/draft.ts";
import type { Entity } from "../home/entities.ts";
import { display } from "../explore/inspection/attributes.ts";
import { cardMarkdown } from "../hover/hover-markdown.ts";
import { practiceRemote, practiceScheme } from "../practice/hallway.ts";
import { LiveDraft } from "./live-draft.ts";
import type { LineEnds } from "./line-ends.ts";
import { liveFeedback, liveMarks, type LineMark } from "./live-marks.ts";

const verdictSource = () =>
  t("Evaluated by Home Assistant. No actions are run.");
const practiceSource = () =>
  t(
    "Practice home. Its sensors have fixed values. Nothing is switched or saved.",
  );

const colors = {
  quiet: "descriptionForeground",
  flash: "editorInfo.foreground",
};

export function registerLiveEditor(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  resolve: Parameters<typeof registerLinkedLive>[2],
  ends: LineEnds,
) {
  const conditionIcon = (name: string) =>
    window.createTextEditorDecorationType({
      gutterIconPath: Uri.joinPath(
        context.extensionUri,
        "media",
        `${name}.svg`,
      ),
      gutterIconSize: "contain",
    });
  // A condition that does not pass is an answer, not an error. Red stays for
  // something broken. Without a connection, both step back into a dashed ring.
  const icons = {
    pass: conditionIcon("pass"),
    fail: conditionIcon("not-passed"),
    passEarlier: conditionIcon("pass-earlier"),
    failEarlier: conditionIcon("not-passed-earlier"),
  };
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
    timer?: ReturnType<typeof setTimeout>;
    // It brings its own home, so no connection comes, goes or changes for it.
    practice?: boolean;
    // Until then it was drawn a moment ago, and an answer can wait its turn.
    settling?: ReturnType<typeof setTimeout>;
    behind?: boolean;
  };
  const views = new Map<TextDocument, View>();
  let remote: Remote | undefined;
  // The home whose connection dropped, and the readings from that moment.
  let away: { home: string; values: Entity[] } | undefined;
  const paintAll = () => {
    for (const doc of views.keys()) paint(doc);
  };
  const paintViews = (practice: boolean) => {
    for (const [doc] of viewsOf(practice)) paint(doc);
  };
  const readings = conditionFeed(() => paintViews(false));
  const practiceReadings = conditionFeed(() => paintViews(true));

  // One sensor can change the answer of a lot of conditions, and each of those
  // comes by itself. The first is drawn at once, the others together.
  function paintSoon(doc: TextDocument) {
    const view = views.get(doc);
    if (!view) return;
    if (view.settling) {
      view.behind = true;
      return;
    }
    view.behind = false;
    paint(doc);
    view.settling = setTimeout(() => {
      view.settling = undefined;
      if (view.behind) paintSoon(doc);
    }, 100);
  }

  function watch(
    doc: TextDocument,
    client: ConstructorParameters<typeof LiveDraft>[0],
  ) {
    return new LiveDraft(
      client,
      () => paint(doc),
      () => paintSoon(doc),
    );
  }

  function viewsOf(practice: boolean) {
    return Array.from(views).filter(([, view]) => !!view.practice === practice);
  }

  function conditionsOf(practice: boolean) {
    return viewsOf(practice).flatMap(([, { live }]) =>
      live.connected
        ? live.indicators.flatMap((item) => item.condition ?? [])
        : [],
    );
  }

  function followConditions() {
    readings.follow(remote?.client, conditionsOf(false));
  }
  function update(doc: TextDocument, { live, practice }: View) {
    live.update(doc.getText());
    if (practice)
      practiceReadings.follow(practiceRemote.client, conditionsOf(true));
    else followConditions();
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
    if (!view) {
      void window.showInformationMessage(
        t("Live checks aren’t ready for this document."),
      );
      return;
    }
    const rows = marksFor(doc, view)
      .lines.filter((mark) => mark.endLine < doc.lineCount)
      .sort((a, b) => a.line - b.line)
      .map((mark) => ({
        // Keep the verdict and its evidence together when detail is hidden.
        label: [
          t("Line {0} · {1}", mark.line + 1, display(mark.description, 300)),
          ...evidence(mark, view).map(({ label, value }) =>
            display(
              mark.earlier
                ? label + ": " + value
                : t("{0} currently reads {1}", label, value),
              300,
            ),
          ),
        ].join(" · "),
        detail:
          [
            mark.rule && display(mark.rule, 300),
            mark.icon && source(mark, view),
          ]
            .filter(Boolean)
            .join(" ") || undefined,
        line: mark.line,
      }));
    if (!rows.length) {
      void window.showInformationMessage(
        t("No live trigger or condition checks to show here."),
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
      views.get(doc) !== view
    )
      return;
    const target = doc.lineAt(selected.line).range;
    editor.selection = new Selection(target.start, target.end);
    editor.revealRange(target);

    // Without this, the focus stays in the view or status bar it started from.
    await commands.executeCommand("workbench.action.focusActiveEditorGroup");
  }

  // What the condition looked at, now or when the connection dropped.
  function evidence({ condition, earlier }: LineMark, view?: View) {
    if (view?.practice)
      return conditionValues(condition, practiceReadings.values());
    const values = earlier ? away?.values : readings.values();
    return conditionValues(condition, values ?? []);
  }

  function source({ earlier }: LineMark, view?: View) {
    if (view?.practice) return practiceSource();
    return earlier ? t("No connection since {0}.", earlier) : verdictSource();
  }

  // The answer first, then why, then where it comes from.
  function hoverFor(mark: LineMark, view?: View) {
    const { icon, earlier, description } = mark;
    // A practice home has no now: what it reads never changes.
    const current = icon && !earlier && !view?.practice;
    return cardMarkdown({
      kind: icon ?? mark.kind,
      title: current ? t("{0} now", description) : description,
      description: mark.rule,
      facts:
        icon || earlier
          ? [
              ...(icon ? evidence(mark, view) : []),
              { label: t("Live check"), value: source(mark, view) },
            ]
          : undefined,
    });
  }

  function marksFor(doc: TextDocument, view: View | undefined) {
    const draft = lookup(doc.uri);
    const local = doc.isDirty || !!draft?.snapshot;
    const practice = view?.practice;
    return view
      ? // What a practice home cannot decide gets no mark. It has nothing to
        // connect to or to wait for either.
        liveMarks(
          view.live.indicators.filter((item) => !practice || !item.pending),
          {
            feedback: practice ? "results" : feedback(),
            practice,
            local,
            file: doc.uri.scheme !== "spook",
            reduceMotion: workspace
              .getConfiguration("workbench")
              .get("reduceMotion"),
            highContrast: highContrast(),
          },
        )
      : { lines: [], templates: [] };
  }

  // VS Code draws a whole kind of mark again when it gets one, also the same.
  const drawn = new WeakMap<
    TextEditor,
    Map<TextEditorDecorationType, string>
  >();
  function draw(
    editor: TextEditor,
    kind: TextEditorDecorationType,
    options: DecorationOptions[],
  ) {
    const known = drawn.get(editor) ?? new Map();
    drawn.set(editor, known);
    // A MarkdownString keeps its text out of JSON.
    const next = JSON.stringify(options, (key, value) =>
      key === "hoverMessage" ? value?.value : value,
    );
    if ((known.get(kind) ?? "[]") === next) return;
    known.set(kind, next);
    editor.setDecorations(kind, options);
  }

  function paint(doc: TextDocument) {
    const view = views.get(doc);
    const marks = marksFor(doc, view);
    const local = doc.isDirty || !!lookup(doc.uri)?.snapshot;
    const contrast = highContrast();
    const conditions: Record<keyof typeof icons, DecorationOptions[]> = {
      pass: [],
      fail: [],
      passEarlier: [],
      failEarlier: [],
    };
    const lines = marks.lines.filter((mark) => mark.endLine < doc.lineCount);
    ends.claim(
      doc,
      "live",
      lines.flatMap((mark) => (mark.label ? mark.line : [])),
    );
    const labels: DecorationOptions[] = [];
    const highlights: DecorationOptions[] = [];
    for (const mark of marks.templates) {
      labels.push({
        range: new Range(doc.positionAt(mark.start), doc.positionAt(mark.end)),
        hoverMessage: cardMarkdown({
          kind: "template",
          title: local ? t("Draft template") : t("Template result"),
          value: mark.value,
          facts: mark.earlier
            ? [
                {
                  label: t("Live check"),
                  value: t("No connection since {0}.", mark.earlier),
                },
              ]
            : undefined,
        }),
      });
    }

    for (const mark of lines) {
      const range = doc.lineAt(mark.line).range;
      const hoverMessage = hoverFor(mark, view);
      const speaks = mark.label && ends.free(doc, "live", mark.line);
      const after = speaks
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
        const icon = mark.earlier
          ? (`${mark.icon}Earlier` as const)
          : mark.icon;
        conditions[icon].push({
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
      for (const icon of Object.keys(icons) as (keyof typeof icons)[])
        draw(editor, icons[icon], conditions[icon]);
      draw(editor, annotations, labels);
      draw(editor, contrast ? contrastFlash : flash, highlights);
      draw(editor, contrast ? flash : contrastFlash, []);
    }
  }

  function detach(doc: TextDocument) {
    const view = views.get(doc);
    if (!view) return;
    clearTimeout(view.timer);
    clearTimeout(view.settling);
    view.live.dispose();
    views.delete(doc);
    paint(doc);
  }

  function remove(doc: TextDocument) {
    if (!views.has(doc)) return;
    detach(doc);
    followConditions();
  }

  const files = registerLinkedLive(
    context,
    () => remote,
    resolve,
    (doc, section) => {
      if (!remote) return;
      const view: View = views.get(doc) ?? {
        live: watch(doc, remote.client),
      };
      views.set(doc, view);
      view.live.updateLinked(section);
      // Only now it is sure that the file still belongs to this home.
      view.live.resume(remote.client);
      followConditions();
    },
    remove,
  );

  // Somebody asked for this one, so it also works with live checks off. They
  // never leave this computer.
  function practise(doc: TextDocument) {
    if (views.has(doc)) return paint(doc);
    const live = watch(doc, practiceRemote.client);
    const view: View = { live, practice: true };
    views.set(doc, view);
    update(doc, view);
  }

  function sync() {
    const visible = new Set(
      window.visibleTextEditors.map((editor) => editor.document),
    );
    for (const doc of views.keys()) if (!visible.has(doc)) detach(doc);
    for (const doc of visible)
      if (doc.uri.scheme === practiceScheme) practise(doc);

    // Off means no subscriptions at all, not just hidden marks.
    const off = feedback() === "off";
    if (away && !remote && !off) {
      paintAll();
      return;
    }
    if (!remote || off) {
      for (const [doc] of viewsOf(false)) detach(doc);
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
      const live = watch(doc, remote.client);
      views.set(doc, { live });
      live.update(doc.getText());
    }
    followConditions();
  }

  // The connection dropped by itself. What was known stays in place, and no
  // longer claims to be about now.
  function lose() {
    if (!remote) return;
    // A second drop can come before the first new reading.
    const values = readings.values();
    away = {
      home: remote.home,
      values: values.length ? values : (away?.values ?? []),
    };
    const now = new Date();
    for (const [, view] of viewsOf(false)) {
      clearTimeout(view.timer);
      view.timer = undefined;
      view.live.lose(now);
    }
    files.lose();
    remote = undefined;
    readings.follow(undefined, []);
    sync();
  }

  // Back at the same home: every mark waits in place for its own new answer.
  // A file waits until it is sure that it still belongs to this home.
  function resume(next: Remote) {
    remote = next;
    for (const [doc, { live }] of viewsOf(false)) {
      if (doc.uri.scheme !== "spook") continue;
      // First what the text says now, so nothing is asked for what is gone.
      live.update(doc.getText());
      live.resume(next.client);
    }
    sync();
  }

  // What was refused can have been too early.
  function homeStarted() {
    for (const [, { live }] of viewsOf(false)) live.retry();
    followConditions();
  }

  function changeHome(next?: Remote, lost = false) {
    if (!next && lost) return lose();
    if (next && next.home === (remote?.home ?? away?.home)) {
      lose();
      return resume(next);
    }

    for (const [doc] of viewsOf(false)) detach(doc);
    files.stop();
    away = undefined;
    readings.follow(undefined, []);
    remote = next;
    sync();
  }

  context.subscriptions.push(
    commands.registerCommand("spook.showLiveChecks", showChecks),
    window.onDidChangeVisibleTextEditors(sync),
    workspace.onDidCloseTextDocument(remove),
    // Changing the language of a document closes and opens it. For a tab from
    // before a reload no connection comes along later to look again.
    workspace.onDidOpenTextDocument((doc) => {
      if (doc.uri.scheme === practiceScheme) sync();
    }),
    window.onDidChangeActiveColorTheme(paintAll),
    workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("spook.live.feedback") ||
        event.affectsConfiguration("workbench.reduceMotion")
      )
        sync();
    }),
    workspace.onDidSaveTextDocument((doc) => {
      if (views.has(doc)) paint(doc);
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      const view = views.get(document);
      if (!view || !contentChanges.length) return;
      view.live.move(document, contentChanges);
      paint(document);

      // The file checks follow their project, which hears of this edit too.
      const home = view.practice || (remote && document.uri.scheme === "spook");
      if (!home) return;
      clearTimeout(view.timer);
      view.timer = setTimeout(() => {
        view.timer = undefined;
        update(document, view);
      }, 250);
    }),
    {
      dispose() {
        changeHome();
        for (const doc of views.keys()) detach(doc);
      },
    },
    ...Object.values(icons),
    annotations,
    flash,
    contrastFlash,
  );
  ends.onDidChange("live", (doc) => {
    if (views.has(doc)) paint(doc);
  });
  return {
    changeHome,
    homeStarted,
    paint,
    refreshFiles: files.refresh,
    stopFiles: files.stop,
  };
}
