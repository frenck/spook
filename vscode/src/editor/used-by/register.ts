import {
  CodeLens,
  commands,
  Diagnostic,
  DiagnosticSeverity,
  type Disposable,
  EventEmitter,
  languages,
  Range,
  type TextDocument,
  type Uri,
  window,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import { type Away, awayNotice } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { configurationProjects } from "../configuration/workspace.ts";
import type { Draft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import type { SearchFile } from "../search/home-search.ts";
import { macroFiles } from "../templates/macros/files.ts";
import { templateSelector } from "../templates/source.ts";
import { calmProblems } from "../validation/calm/calm-problems.ts";
import { type Change, lineBreaks } from "../validation/calm/moved-range.ts";
import type { Asked, User } from "./count.ts";
import {
  type Counted,
  countUsers,
  type Findings,
  findingsOf,
  keptFindings,
  targetOf,
} from "./gather.ts";
import { homeReader } from "./home.ts";
import { type Shown, showUsers } from "./list.ts";
import { mayHaveUsers, type Page, pages } from "./pages.ts";
import { savedTexts } from "./saved-texts.ts";
import type { Subject } from "./subjects.ts";
import type { Target } from "./users.ts";
import { misfitText, neverCounted, usedByLine } from "./words.ts";

// Nobody reads the line while typing, and a count is not free.
const pause = 300;
// A home that starts or reloads says a lot in a short time.
const settling = 2000;

type View = Findings & {
  subject: Pick<Subject, "kind" | "id" | "name">;
  line: number;
  counted?: Counted;
};

type Options = {
  current(): Remote | undefined;
  away(): Away | undefined;
  data(): HomeData | undefined;
  lookup(uri: Uri): Draft | undefined;
  projects: ReturnType<typeof configurationProjects>;
  linked(folder: WorkspaceFolder): boolean;
  open(user: User, target: Target): Promise<void>;
  // What else somebody can do with a macro, right next to its line.
  macroCommand: { command: string; title: () => string };
};

const list = "spook.showUsers";

function title({ subject, counted, findings }: View) {
  if (!counted) return t("Looking for who uses this…");
  const misfits = new Set(findings.flatMap(({ users }) => users));
  return usedByLine({
    ...counted,
    kind: subject.kind,
    users: counted.users.map((user) => ({
      kind: user.kind,
      misfit: misfits.has(user),
    })),
  });
}

function notes({ subject, counted }: View, away?: Away) {
  return [
    away && awayNotice(away),
    ...(counted?.gaps ?? []),
    ...(counted && !counted.users.length ? counted.doubts : []),
    !away && counted?.problem,
    ...neverCounted(subject.kind),
  ].flatMap((note) => note || []);
}

// The line stays above its item while somebody types above it.
function movedLine(line: number, changes: readonly Change[]) {
  let moved = line;
  for (const { range, text } of changes) {
    const { start, end } = range;
    const above = end.line < line || (end.line === line && !end.character);
    if (above || (start.line < line && end.line === line))
      moved += lineBreaks(text) - (end.line - start.line);
  }
  return Math.max(0, moved);
}

function sameView(a: View[] | undefined, b: View[]) {
  return (
    a?.length === b.length &&
    b.every(
      (view, index) =>
        view.line === a[index].line &&
        view.subject.id === a[index].subject.id &&
        title(view) === title(a[index]),
    )
  );
}

// Who uses a script, a blueprint or a macro, in one line above it.
export function registerUsedBy(options: Options) {
  const { current, away, data, lookup, projects, linked } = options;
  const shown = new Map<string, View[]>();
  const running = new Map<string, object>();
  const waiting = new Map<string, ReturnType<typeof setTimeout>>();
  const lenses = new EventEmitter<void>();
  const problems = calmProblems("spook.usedBy");
  const macros = macroFiles();
  const saved = savedTexts();
  const reader = homeReader(() => checkVisible(0));
  let settle: ReturnType<typeof setTimeout> | undefined;
  let closeList: (() => void) | undefined;

  // A home that dropped still has its folders. Nobody unlinked them.
  const homes = new Map<string, string | undefined>();
  function belongs(folder: WorkspaceFolder) {
    const key = folder.uri.toString();
    if (current()) homes.set(key, linked(folder) ? reader.home : undefined);
    return !!reader.home && homes.get(key) === reader.home;
  }

  const { get: pageOf } = pages({
    lookup,
    projects,
    macros,
    saved: saved.get,
    home: () => reader.home,
    belongs,
    asksHome: () =>
      workspace.getConfiguration("spook.checks").get("askHome", true),
  });

  // An unchanged text gives the same object, so it is only read once.
  const drafts = new WeakMap<
    TextDocument,
    { version: number; file: SearchFile & { unsaved: boolean } }
  >();
  function openDrafts() {
    return workspace.textDocuments.flatMap((doc) => {
      const draft = lookup(doc.uri);
      if (
        !draft ||
        doc.isClosed ||
        draft.isNew ||
        draft.accessIssue ||
        draft.home !== reader.home
      )
        return [];
      const text = doc.getText();
      const unsaved = draft.original !== text;
      const known = drafts.get(doc);
      if (known?.version === doc.version && known.file.unsaved === unsaved)
        return [known.file];
      const file = { ref: draft.ref, key: draft.key, text, unsaved };
      drafts.set(doc, { version: doc.version, file });
      return [file];
    });
  }

  const sources = { reader, data, open: openDrafts };

  function publish(doc: TextDocument, page: Page, views: View[]) {
    const items = views.flatMap(({ findings }, index) => {
      const { kind, spanOf } = page.subjects[index];
      return findings.map(({ misfit, users }) => {
        const { start, end } = spanOf(misfit.name);
        const problem = new Diagnostic(
          new Range(doc.positionAt(start), doc.positionAt(end)),
          misfitText(
            kind,
            misfit,
            users.map(({ name }) => name),
          ),
          DiagnosticSeverity.Warning,
        );
        problem.source = "Spook";
        problem.code = kind + ".used_by";
        return problem;
      });
    });
    problems.set(doc.uri, items);
  }

  function show(key: string, views: View[]) {
    const same = sameView(shown.get(key), views);
    shown.set(key, views);
    if (!same) lenses.fire();
  }

  function forget(uri: Uri) {
    const key = uri.toString();
    problems.delete(uri);
    if (shown.delete(key)) lenses.fire();
  }

  async function viewOf(
    page: Page,
    subject: Subject,
    before: View | undefined,
    asked: Asked,
  ): Promise<Omit<View, "line">> {
    const old = page.before?.find(({ id }) => id === subject.id);
    // The files of a home that dropped can be out of reach. That takes nothing
    // away from the count.
    const held = away() && !page.folders && before?.counted;
    const counted =
      held ||
      (await countUsers(page, subject, asked, sources)) ||
      before?.counted;
    const { kind, id, name, contract } = subject;
    const about = { subject: { kind, id, name }, counted };
    const users = counted?.users ?? [];
    // Halfway a word nobody knows what it asks, so the last answer stays.
    if (!contract && old?.contract && before)
      return { ...about, ...keptFindings(before, users) };
    return { ...about, ...findingsOf(old?.contract, contract, users) };
  }

  async function check(doc: TextDocument, exact?: string) {
    const key = doc.uri.toString();
    clearTimeout(waiting.get(key));
    waiting.delete(key);
    const turn = {};
    running.set(key, turn);
    const { version } = doc;
    const valid = () =>
      running.get(key) === turn && !doc.isClosed && doc.version === version;

    try {
      const page = await pageOf(doc);
      if (!valid() || page === "later") return;
      if (!page) return forget(doc.uri);
      if (!page.current()) return;

      const { subjects } = page;
      const known = (id: string) =>
        shown.get(key)?.find((view) => view.subject.id === id);
      const line = ({ at }: Subject) => doc.positionAt(at).line;
      // The line is there at once, so nothing moves when the answer comes.
      if (!shown.has(key))
        show(
          key,
          subjects.map((subject) => ({
            subject,
            line: line(subject),
            findings: [],
            unchecked: [],
          })),
        );

      const views: View[] = [];
      for (const subject of subjects) {
        const asked = {
          many: subjects.length > 1,
          exact: exact === subject.id,
        };
        const view = await viewOf(page, subject, known(subject.id), asked);
        if (!valid() || !page.current()) return;
        views.push({ ...view, line: line(subject) });
      }
      publish(doc, page, views);
      show(key, views);
    } finally {
      if (running.get(key) === turn) running.delete(key);
    }
  }

  function schedule(doc: TextDocument, wait: number) {
    if (doc.isClosed || !mayHaveUsers(doc)) return;
    const key = doc.uri.toString();
    clearTimeout(waiting.get(key));
    waiting.set(
      key,
      setTimeout(() => {
        // Something that cannot be read now leaves the line as it was.
        check(doc).catch(() => undefined);
      }, wait),
    );
  }

  // Only what somebody can see is worth counting. The rest follows as soon as
  // it is on the screen.
  function checkVisible(wait: number) {
    for (const doc of new Set(
      window.visibleTextEditors.map(({ document }) => document),
    ))
      schedule(doc, wait);
  }

  function homeChanged() {
    clearTimeout(settle);
    settle = setTimeout(() => {
      reader.refresh();
      checkVisible(0);
    }, settling);
  }

  function viewAt(key: string, id: string): Shown | undefined {
    const view = shown.get(key)?.find(({ subject }) => subject.id === id);
    if (!view) return;
    return {
      title: title(view),
      users: view.counted?.users ?? [],
      findings: view.findings,
      unchecked: view.unchecked,
      notes: notes(view, away()),
      doors: {
        connect: !current() && !away(),
        back: !!away(),
        again: !!current() && !!view.counted?.problem,
        link:
          workspace.isTrusted &&
          !!workspace.workspaceFolders?.length &&
          (!!view.counted?.onlyFiles || !!view.counted?.gaps.length),
      },
    };
  }

  async function select(key: string, id: string) {
    const doc = workspace.textDocuments.find(
      ({ uri, isClosed }) => !isClosed && uri.toString() === key,
    );
    if (!doc) return;
    const { home } = reader;
    await showUsers({
      opened: (close) => (closeList = close),
      view: () => viewAt(key, id),
      // The line can do with one answer for a whole file. Somebody who wants to
      // see them gets the full answer.
      async refresh(again) {
        if (again) reader.refresh();
        await check(doc, id);
        await reader.settled();
        await check(doc, id);
      },
      async open(user) {
        const page = await pageOf(doc);
        const subject =
          page && page !== "later"
            ? page.subjects.find((item) => item.id === id)
            : undefined;
        if (!page || page === "later" || !subject) return;
        // Reading the page takes a moment. A file is the same for every home.
        if (reader.home !== home && !("path" in user.place)) return;
        await options.open(user, targetOf(subject, page, reader));
      },
    });
  }

  function lensesOf(doc: TextDocument) {
    const key = doc.uri.toString();
    return (shown.get(key) ?? []).flatMap((view) => {
      const range = new Range(view.line, 0, view.line, 0);
      const { kind, id } = view.subject;
      const line = new CodeLens(range, {
        title: title(view),
        tooltip: notes(view, away()).join("\n\n"),
        command: list,
        arguments: [key, id],
      });
      if (kind !== "macro") return [line];
      const { command, title: name } = options.macroCommand;
      return [
        line,
        new CodeLens(range, {
          title: name(),
          command,
          arguments: [doc.uri, id],
        }),
      ];
    });
  }

  const macroWatcher = workspace.createFileSystemWatcher(
    "**/custom_templates/**/*.jinja",
  );
  function macrosChanged() {
    macros.forget();
    checkVisible(pause);
  }

  const listeners: Disposable[] = [
    lenses,
    problems,
    saved,
    macroWatcher,
    macroWatcher.onDidCreate(macrosChanged),
    macroWatcher.onDidChange(macrosChanged),
    macroWatcher.onDidDelete(macrosChanged),
    languages.registerCodeLensProvider(
      [...templateSelector, { scheme: "spook-shared" }],
      {
        onDidChangeCodeLenses: lenses.event,
        async provideCodeLenses(doc) {
          if (!mayHaveUsers(doc)) return [];
          const key = doc.uri.toString();
          if (!shown.has(key) && !running.has(key)) schedule(doc, 0);
          return lensesOf(doc);
        },
      },
    ),
    commands.registerCommand(list, select),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (!mayHaveUsers(document)) return;
      for (const view of shown.get(document.uri.toString()) ?? [])
        view.line = movedLine(view.line, contentChanges);
      // Another text on the screen can be the one that uses it.
      checkVisible(pause);
    }),
    workspace.onDidSaveTextDocument((doc) => {
      if (mayHaveUsers(doc)) checkVisible(pause);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      const key = doc.uri.toString();
      clearTimeout(waiting.get(key));
      waiting.delete(key);
      running.delete(key);
      shown.delete(key);
      if (mayHaveUsers(doc)) checkVisible(pause);
    }),
    window.onDidChangeVisibleTextEditors(() => checkVisible(0)),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.checks.askHome")) checkVisible(0);
    }),
  ];

  return {
    // A file changed, or what a folder is linked to.
    refresh: () => checkVisible(pause),
    homeChanged,
    changeHome(remote: Remote | undefined, home: string | undefined) {
      if (home !== reader.home) {
        // The rows of a home lead nowhere in the next one.
        if (reader.home) closeList?.();
        homes.clear();
        shown.clear();
        problems.clear();
        lenses.fire();
      }
      reader.changeHome(remote, home);
      checkVisible(0);
    },
    dispose() {
      clearTimeout(settle);
      for (const timer of waiting.values()) clearTimeout(timer);
      for (const listener of listeners) listener.dispose();
    },
  };
}
