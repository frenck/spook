import {
  CodeLens,
  commands,
  Disposable,
  EventEmitter,
  type ExtensionContext,
  type FileChangeEvent,
  FileChangeType,
  FileSystemError,
  type FileSystemProvider,
  FileType,
  languages,
  Range,
  Selection,
  StatusBarAlignment,
  TabInputText,
  TabInputTextDiff,
  type TextDocument,
  TextDocumentSaveReason,
  Uri,
  window,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { setContext } from "../../context-key.ts";
import { t } from "../../i18n.ts";
import { observers } from "../live/observers.ts";
import type { RunMatch } from "../runs/run-matches.ts";
import { runs } from "../runs/trace-data.ts";
import {
  decide,
  hallway,
  practiceRemote,
  practiceRun,
  practiceScheme,
  practiceText,
} from "./hallway.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// The tab is named after the file, so the name says that it is practice.
export const practiceUri = () =>
  Uri.from({
    scheme: practiceScheme,
    path: `/${t("Practice")} · ${t("Hallway lighting")}.yaml`,
  });

// Whether every condition gets a yes. Undefined while a line is unfinished.
export function allPass(text: string): boolean | undefined {
  let readable = true;
  const conditions = observers(text, undefined, () => {
    readable = false;
  }).filter(({ kind }) => kind === "condition");
  if (!readable) return;
  return (
    conditions.length > 0 &&
    conditions.every(({ fields }) => decide(fields.condition))
  );
}

export function registerPractice(
  context: ExtensionContext,
  connected: () => Remote | undefined,
  openRun: (remote: Remote, match: RunMatch) => Promise<void>,
  isPracticeRun: (uri: Uri) => boolean,
) {
  const changes = new EventEmitter<FileChangeEvent[]>();
  const lensesChanged = new EventEmitter<void>();
  // Only in memory, and only for as long as its tab is open. Made when the
  // person reads it: it needs the YAML library, and most starts of VS Code do
  // not.
  let content: Uint8Array | undefined;
  const read = () => (content ??= encoder.encode(practiceText()));
  let modified = Date.now();
  let passes = false;

  const status = window.createStatusBarItem(
    "spook.practice",
    StatusBarAlignment.Left,
    89,
  );
  status.name = t("Practice hallway");
  status.text = "$(mortar-board) " + t("Practice hallway");
  status.tooltip = t(
    "Practice home. Its sensors have fixed values. Nothing is switched or saved.",
  );
  status.command = "spook.practiceMenu";

  function known(uri: Uri) {
    if (uri.path !== practiceUri().path) throw FileSystemError.FileNotFound();
  }
  const readonlyOperation = () => {
    throw FileSystemError.NoPermissions();
  };
  const provider: FileSystemProvider = {
    onDidChangeFile: changes.event,
    watch: () => new Disposable(() => {}),
    stat(uri) {
      known(uri);
      const { length } = read();
      return { type: FileType.File, ctime: 0, mtime: modified, size: length };
    },
    readFile(uri) {
      known(uri);
      return read();
    },
    writeFile(uri, next) {
      known(uri);
      content = next;
      modified = Date.now();
    },
    readDirectory: () => [],
    createDirectory: readonlyOperation,
    delete: readonlyOperation,
    rename: readonlyOperation,
  };

  function isOpen() {
    return window.tabGroups.all.some((group) =>
      group.tabs.some(({ input }) => {
        const uri =
          input instanceof TabInputText
            ? input.uri
            : input instanceof TabInputTextDiff
              ? input.modified
              : undefined;
        return uri?.scheme === practiceScheme;
      }),
    );
  }

  // VS Code can keep the text for a while after its tab closed. It has to read
  // the fresh one before the next start.
  function startOver() {
    passes = false;
    if (!content || decoder.decode(content) === practiceText()) return;
    content = encoder.encode(practiceText());
    modified = Math.max(Date.now(), modified + 1);
    changes.fire([{ type: FileChangeType.Changed, uri: practiceUri() }]);
  }

  async function openDocument() {
    if (!isOpen()) startOver();
    return workspace.openTextDocument(practiceUri());
  }

  // Start on the condition, where the hover also opens from the keyboard.
  async function open() {
    const started = isOpen();
    const doc = await openDocument();
    const editor = await window.showTextDocument(doc, { preview: false });
    if (started) return;

    const condition = observers(doc.getText()).find(
      ({ kind }) => kind === "condition",
    );
    if (!condition) return;
    const { start } = doc.lineAt(condition.line).range;
    editor.selection = new Selection(start, start);
  }

  function showRun() {
    const [run] = runs([practiceRun()], hallway.domain, hallway.key);
    return openRun(practiceRemote, { ...hallway, run });
  }

  // The same choices as above the first line, for a person who switched those
  // off.
  async function menu() {
    const next = connected()
      ? { label: t("Open Automation…"), command: "spook.openAutomation" }
      : { label: t("Connect to Home Assistant"), command: "spook.connect" };
    const picked = await window.showQuickPick(
      [
        {
          label: t("Open Recorded Run"),
          command: "spook.openPracticeRun",
        },
        next,
      ],
      {
        title: t("Practice hallway"),
        placeHolder: t(
          "Practice home. Its sensors have fixed values. Nothing is switched or saved.",
        ),
      },
    );
    if (picked) await commands.executeCommand(picked.command);
  }

  function lenses(doc: TextDocument) {
    const top = new Range(0, 0, 0, 0);
    // One unfinished line does not undo what was right before it.
    passes = allPass(doc.getText()) ?? passes;

    const result = [
      new CodeLens(top, {
        title: "$(history) " + t("Open Recorded Run"),
        command: "spook.openPracticeRun",
      }),
    ];
    if (passes)
      result.push(
        new CodeLens(
          top,
          connected()
            ? {
                title: t(
                  "The condition passes at 12 lx. Open an automation of your own…",
                ),
                command: "spook.openAutomation",
              }
            : {
                title: t(
                  "The condition passes at 12 lx. Connect your own home…",
                ),
                command: "spook.connect",
              },
        ),
      );
    return result;
  }

  let practising = false;
  function show() {
    const uri = window.activeTextEditor?.document.uri;
    const next = !!uri && (uri.scheme === practiceScheme || isPracticeRun(uri));
    if (next === practising) return;
    practising = next;
    if (next) status.show();
    else status.hide();
    void setContext("spook.practice", next);
  }

  // Changing the language opens the same document again. Do it once.
  const opened = new WeakSet<TextDocument>();
  context.subscriptions.push(
    changes,
    lensesChanged,
    status,
    workspace.registerFileSystemProvider(practiceScheme, provider, {
      isCaseSensitive: true,
    }),
    languages.registerCodeLensProvider(
      { scheme: practiceScheme },
      {
        onDidChangeCodeLenses: lensesChanged.event,
        provideCodeLenses: lenses,
      },
    ),
    commands.registerCommand("spook.tryHallway", open),
    // Not contributed: the status bar and the lines above the YAML use these.
    commands.registerCommand("spook.practiceMenu", menu),
    commands.registerCommand("spook.openPracticeRun", showRun),
    window.onDidChangeActiveTextEditor(show),
    window.tabGroups.onDidChangeTabs(({ closed }) => {
      if (closed.length && !isOpen()) startOver();
    }),
    workspace.onDidOpenTextDocument((doc) => {
      if (doc.uri.scheme !== practiceScheme || opened.has(doc)) return;
      opened.add(doc);
      void languages.setTextDocumentLanguage(doc, "spook-yaml").then(
        undefined,
        () => undefined, // The editor may have closed in the meantime.
      );
    }),
    workspace.onWillSaveTextDocument(({ document, reason }) => {
      if (
        document.uri.scheme === practiceScheme &&
        reason === TextDocumentSaveReason.Manual
      )
        void window.showInformationMessage(
          t(
            "This is practice. Nothing was saved, not in a home and not on this computer.",
          ),
        );
    }),
  );
  show();
  return {
    open: openDocument,
    // The last line leads to your own home, or into it.
    homeChanged: () => lensesChanged.fire(),
  };
}
