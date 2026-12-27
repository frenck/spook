import {
  commands,
  type Disposable,
  languages,
  type Uri,
  window,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import type { ConfigurationProjects } from "../configuration/workspace.ts";
import type { Draft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import { openDocument } from "../open-document.ts";
import { macroFiles } from "../templates/macros/files.ts";
import { templateSelector } from "../templates/source.ts";
import type { User } from "./count.ts";
import { targetOf } from "./gather.ts";
import { homeReader } from "./home.ts";
import { showUsers, type UsageList } from "./list.ts";
import { openDrafts } from "./open-drafts.ts";
import { OpenPages } from "./open-pages.ts";
import { mayHaveUsers, pages } from "./pages.ts";
import { savedTexts } from "./saved-texts.ts";
import type { Target } from "./users.ts";
import {
  type MacroCommand,
  notes,
  showUsersCommand,
  title,
  viewLenses,
} from "./view.ts";

// The line does not matter while typing, and a count is not free.
const pause = 300;
// A home that starts or reloads says a lot in a short time.
const settling = 2000;

type Options = {
  current(): Remote | undefined;
  away(): Away | undefined;
  data(): HomeData | undefined;
  lookup(uri: Uri): Draft | undefined;
  projects: ConfigurationProjects;
  linked(folder: WorkspaceFolder): boolean;
  open(user: User, target: Target): Promise<void>;
  // What else there is to do with a macro, right next to its line.
  macroCommand: MacroCommand;
};

// Who uses a script, a blueprint or a macro, in one line above it.
export function registerUsedBy(options: Options) {
  const { current, away, data, lookup, projects, linked } = options;
  const macros = macroFiles();
  const saved = savedTexts();
  const reader = homeReader(() => open.checkVisible(0));
  let settle: ReturnType<typeof setTimeout> | undefined;
  let closeList: (() => void) | undefined;

  // A home that dropped still has its folders. Their links did not change.
  const homes = new Map<string, string | undefined>();
  function belongs(folder: WorkspaceFolder) {
    const key = folder.uri.toString();
    if (current()) homes.set(key, linked(folder) ? reader.home : undefined);
    return !!reader.home && homes.get(key) === reader.home;
  }

  const currentHome = () => reader.home;
  const { get: pageOf } = pages({
    lookup,
    projects,
    macros,
    saved: saved.get,
    home: currentHome,
    belongs,
    asksHome: () =>
      workspace.getConfiguration("spook.checks").get("askHome", true),
  });
  const open = new OpenPages(
    pageOf,
    { reader, data, open: openDrafts(lookup, currentHome) },
    away,
  );

  function listOf(uri: Uri, id: string): UsageList | undefined {
    const view = open.viewsOf(uri).find(({ subject }) => subject.id === id);
    if (!view) return;
    const { counted, findings, unchecked } = view;
    return {
      title: title(view),
      users: counted?.users ?? [],
      findings,
      unchecked,
      notes: notes(view, away()),
      doors: {
        connect: !current() && !away(),
        back: !!away(),
        again: !!current() && !!counted?.problem,
        link:
          workspace.isTrusted &&
          !!workspace.workspaceFolders?.length &&
          (!!counted?.onlyFiles || !!counted?.gaps.length),
      },
    };
  }

  async function select(key: string, id: string) {
    const doc = openDocument(key);
    if (!doc) return;
    const { home } = reader;
    await showUsers({
      opened: (close) => (closeList = close),
      view: () => listOf(doc.uri, id),
      // The line can do with one answer for a whole file. The list gets the
      // full answer.
      async refresh(again) {
        if (again) reader.refresh();
        await open.check(doc, id);
        await reader.settled();
        await open.check(doc, id);
      },
      async open(user) {
        const page = await pageOf(doc);
        if (!page || page === "later") return;
        const subject = page.subjects.find((item) => item.id === id);
        if (!subject) return;
        // Reading the page takes a moment. A file is the same for every home.
        if (reader.home !== home && !("path" in user.place)) return;
        await options.open(user, targetOf(subject, page, reader));
      },
    });
  }

  const macroWatcher = workspace.createFileSystemWatcher(
    "**/custom_templates/**/*.jinja",
  );
  function macrosChanged() {
    macros.forget();
    open.checkVisible(pause);
  }

  const listeners: Disposable[] = [
    open,
    saved,
    macroWatcher,
    macroWatcher.onDidCreate(macrosChanged),
    macroWatcher.onDidChange(macrosChanged),
    macroWatcher.onDidDelete(macrosChanged),
    languages.registerCodeLensProvider(
      [...templateSelector, { scheme: "spook-shared" }],
      {
        onDidChangeCodeLenses: open.onDidChange,
        provideCodeLenses(doc) {
          if (!mayHaveUsers(doc)) return [];
          open.startOnce(doc);
          return open
            .viewsOf(doc.uri)
            .flatMap((view) =>
              viewLenses(doc.uri, view, options.macroCommand, away()),
            );
        },
      },
    ),
    commands.registerCommand(showUsersCommand, select),
    workspace.onDidChangeTextDocument((event) => {
      if (!mayHaveUsers(event.document)) return;
      open.move(event);
      // Another text on the screen can be the one that uses it.
      open.checkVisible(pause);
    }),
    workspace.onDidSaveTextDocument((doc) => {
      if (mayHaveUsers(doc)) open.checkVisible(pause);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      open.close(doc.uri);
      if (mayHaveUsers(doc)) open.checkVisible(pause);
    }),
    window.onDidChangeVisibleTextEditors(() => open.checkVisible(0)),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.checks.askHome"))
        open.checkVisible(0);
    }),
  ];

  return {
    // A file changed, or what a folder is linked to.
    refresh: () => open.checkVisible(pause),
    homeChanged() {
      clearTimeout(settle);
      settle = setTimeout(() => {
        reader.refresh();
        open.checkVisible(0);
      }, settling);
    },
    changeHome(remote: Remote | undefined, id: string | undefined) {
      if (id !== reader.home) {
        // The rows of a home lead nowhere in the next one.
        if (reader.home) closeList?.();
        homes.clear();
        open.clear();
      }
      reader.changeHome(remote, id);
      open.checkVisible(0);
    },
    dispose() {
      clearTimeout(settle);
      for (const listener of listeners) listener.dispose();
    },
  };
}
