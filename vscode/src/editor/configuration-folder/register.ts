import {
  commands,
  Disposable,
  EventEmitter,
  type ExtensionContext,
  type FileChangeEvent,
  FileDecoration,
  FileSystemError,
  type FileSystemProvider,
  TextDocumentSaveReason,
  ThemeColor,
  Uri,
  window,
  workspace,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import { studioHome } from "../../connection/home.ts";
import { hasName, homeName, onHomeNames } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { setContext } from "../../context-key.ts";
import { locale, t, withoutLinks } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import type { HomeFolder } from "../configuration/workspace.ts";
import {
  configurationHome,
  configurationRoot,
  configurationScheme,
  gaveFolderName,
  keepFolder,
  mountedFolder,
} from "../workspace/home-workspace.ts";
import { ConfigurationFolder } from "./folder.ts";
import { nameOf } from "./listings.ts";
import { closedReason } from "./reasons.ts";
import { remoteSaveStatus } from "./save-status.ts";

// Only about what the Explorer shows. The home keeps closed what is closed.
const hidesSystemFiles = () =>
  workspace
    .getConfiguration("spook.configurationFolder")
    .get("hideSystemFiles", true);

// The configuration folders of homes, for VS Code. A window can have those of
// more than one home, and is connected to one at a time.
export function registerConfigurationFolders(
  context: ExtensionContext,
  current: () => Remote | undefined,
  startup: (() => Promise<unknown>) | undefined,
  connectLinked: (home: string) => Promise<Remote | undefined>,
  onFilesChanged: (changes: readonly FileChangeEvent[]) => void,
) {
  const events = new EventEmitter<FileChangeEvent[]>();
  const decorated = new EventEmitter<Uri[]>();
  const folders = new Map<string, ConfigurationFolder>();
  let connected: Remote | undefined;
  let lost: Away | undefined;

  function folderAt(uri: Uri): ConfigurationFolder | undefined {
    const place = configurationHome(context, uri);
    if (!place) return;
    const key = place.root.toString();
    let folder = folders.get(key);
    if (!folder) {
      folder = new ConfigurationFolder(context, place, {
        current,
        startup,
        events,
        decorate: (uris) => decorated.fire(uris),
        hidesSystemFiles,
        compare,
      });
      folders.set(key, folder);
      folder.update(connected, lost);
    }
    return folder;
  }

  function at(uri: Uri) {
    const folder = folderAt(uri);
    if (folder) return folder;
    throw FileSystemError.Unavailable(
      t(
        "This computer does not know which home this folder is from. Connect to it and run Spook: Open Configuration Folder.",
      ),
    );
  }

  function together(from: Uri, to: Uri) {
    const folder = at(from);
    if (at(to) !== folder)
      throw FileSystemError.Unavailable(
        t(
          "Spook is connected to one home at a time. Download the files first.",
        ),
      );
    return folder;
  }

  const provider: FileSystemProvider = {
    onDidChangeFile: events.event,
    watch: (uri) => folderAt(uri)?.watch() ?? new Disposable(() => undefined),
    stat: async (uri) => at(uri).stat(uri),
    async readDirectory(uri) {
      const folder = at(uri);
      try {
        return await folder.readDirectory(uri);
      } finally {
        explain(uri);
      }
    },
    readFile: async (uri) => at(uri).readFile(uri),
    writeFile: async (uri, bytes, options) =>
      at(uri).writeFile(uri, bytes, options),
    createDirectory: async (uri) => at(uri).createDirectory(uri),
    rename: async (from, to) => together(from, to).rename(from, to),
    copy: async (from, to) => together(from, to).copy(from, to),
    delete: async (uri, { recursive }) => at(uri).delete(uri, recursive),
  };

  // The Explorer opens a closed folder without a word about why nothing is in
  // it, and does not know that a folder holds more than it shows. For a closed
  // file, VS Code shows the reason itself.
  const explained = new Set<string>();
  function explain(uri: Uri) {
    const folder = folderAt(uri);
    const why = folder?.known(uri)?.closed;
    const cut = folder?.cutAt(uri);
    if ((!why && !cut) || explained.has(uri.path)) return;
    explained.add(uri.path);
    const name = nameOf(uri.path);
    void window.showInformationMessage(
      cut && !why
        ? t(
            "{0} holds more than the Explorer shows here. These are the first {1}, by name.",
            name,
            new Intl.NumberFormat(locale).format(cut),
          )
        : withoutLinks(name) + " · " + closedReason(why),
    );
  }

  const showDestination = remoteSaveStatus(context, (uri) => {
    const folder = folderAt(uri);
    return folder?.known(uri)?.closed ? undefined : folder?.destination(uri);
  });

  // The message of VS Code about a save that failed has no button for this.
  async function compare(folder: ConfigurationFolder, uri: Uri) {
    const choice = await window.showWarningMessage(
      t(
        "Compare your text of {0} with the file as it is now. Save from there to keep yours.",
        nameOf(uri.path),
      ),
      t("Compare"),
    );
    if (!choice || !folder.destination(uri)) return;
    await window.showTextDocument(uri, { preview: false });
    await commands.executeCommand("workbench.files.action.compareWithSaved");
  }

  // Said once, the first time: more than the one who opened this folder gets
  // to these files.
  function tellWhoElse() {
    const told = "spook.configurationFolderTold";
    if (
      !connected ||
      !workspace.isTrusted ||
      !mountedFolder(context, connected.home) ||
      context.globalState.get(told)
    )
      return;
    void context.globalState.update(told, true);
    void window.showInformationMessage(
      t(
        "This is the configuration folder of {0}, with the code that runs there. Other extensions and AI agents in this window can read and change these files too.",
        homeName(connected),
      ),
    );
  }

  function update(remote?: Remote, away?: Away) {
    connected = remote;
    lost = away;
    for (const { uri } of workspace.workspaceFolders ?? []) folderAt(uri);
    for (const folder of folders.values()) folder.update(remote, away);
    showContext();
    showDestination();
  }

  // Why the files of a folder are not there, next to where they would be. VS
  // Code starts with it closed, so its title has to say it too.
  const notice = window.createTreeView("spook.configurationFolderNotice", {
    treeDataProvider: {
      getChildren: () => [],
      getTreeItem: (item: never) => item,
    },
  });
  let settled = !startup;
  // When Spook cannot connect, the notice below offers it.
  void startup?.()
    .catch(() => undefined)
    .then(() => {
      settled = true;
      showContext();
      void offerConnection();
    });

  function waiting() {
    if (!settled || !workspace.isTrusted) return;
    for (const { name, uri } of workspace.workspaceFolders ?? []) {
      const folder = folderAt(uri);
      const waitsFor = folder?.waitsFor();
      if (!folder || !waitsFor) continue;

      // Without a name of its own, it is the folder the person sees.
      const { home } = folder;
      return { name: hasName(home) ? homeName(home) : name, home, waitsFor };
    }
  }

  // A window that opens without a sign-in. A browser never keeps one.
  async function offerConnection() {
    const folder = waiting();
    if (folder?.waitsFor !== "connection") return;
    const choice = await window.showInformationMessage(
      t("Connect to {0} to open its configuration folder.", folder.name),
      t("Connect"),
    );
    if (choice && waiting()?.waitsFor === "connection")
      await connectLinked(folder.home);
  }

  // The Explorer shows a name that the person can change. Only one that came
  // from Spook follows the home. The window of one folder has none: VS Code
  // shows its address there, and that never changes.
  const toFollow = new Set<string>();
  function followNames() {
    if (!workspace.workspaceFile || !workspace.isTrusted) return;
    const mounted = workspace.workspaceFolders ?? [];
    for (const { index, name, uri } of mounted) {
      const home = folderAt(uri)?.home;
      if (!home || !toFollow.delete(home) || !hasName(home)) continue;

      const next = homeName(home);
      if (name === next || !gaveFolderName(context, uri, name)) continue;

      // VS Code takes one change at a time, and tells when it is done.
      void keepFolder(context, { home, root: uri }, next).catch(
        () => undefined,
      );
      if (!workspace.updateWorkspaceFolders(index, 1, { uri, name: next }))
        toFollow.add(home);
      return;
    }
  }

  function renamed() {
    for (const { uri } of workspace.workspaceFolders ?? []) {
      const home = folderAt(uri)?.home;
      if (home) toFollow.add(home);
    }
    followNames();
    showContext();
    showDestination();
  }

  const noticeTitles = {
    home: (name: string) => t("Waiting for {0}", name),
    connection: (name: string) => t("Not connected to {0}", name),
  };

  function showContext() {
    tellWhoElse();
    void setContext(
      "spook.configurationFolder",
      !!connected && !!mountedFolder(context, connected.home),
    );
    const folder = waiting();
    if (folder) notice.title = noticeTitles[folder.waitsFor](folder.name);
    void setContext(
      "spook.configurationFolderWaitsFor",
      folder?.waitsFor ?? "",
    );
  }

  const each =
    <Args extends unknown[]>(
      tell: (
        folder: ConfigurationFolder,
        ...args: Args
      ) => void | Promise<void>,
    ) =>
    (...args: Args) => {
      for (const folder of folders.values()) void tell(folder, ...args);
    };

  context.subscriptions.push(
    notice,
    commands.registerCommand("spook.connectConfigurationFolder", async () => {
      const folder = waiting();
      if (folder) await connectLinked(folder.home);
    }),
    workspace.onDidGrantWorkspaceTrust(showContext),
    events,
    decorated,
    events.event(onFilesChanged),
    workspace.registerFileSystemProvider(configurationScheme, provider, {
      isCaseSensitive: true,
    }),
    window.registerFileDecorationProvider({
      onDidChangeFileDecorations: decorated.event,
      provideFileDecoration(uri) {
        if (uri.scheme !== configurationScheme) return;
        const entry = folderAt(uri)?.known(uri);
        // The words are what a screen reader gets. The signs are for the eye.
        if (entry?.closed)
          return new FileDecoration(
            "🔒",
            closedReason(entry.closed),
            new ThemeColor("disabledForeground"),
          );
        if (entry?.link) return new FileDecoration("⤷", t("Link"));
        return;
      },
    }),
    workspace.onDidOpenTextDocument((doc) => {
      if (doc.uri.scheme === configurationScheme)
        folderAt(doc.uri)?.documentOpened(doc);
    }),
    workspace.onDidChangeTextDocument(
      each((folder, { document }) => folder.documentChanged(document)),
    ),
    workspace.onWillSaveTextDocument(
      each((folder, { document, reason }) =>
        folder.documentSaving(
          document,
          reason !== TextDocumentSaveReason.Manual,
        ),
      ),
    ),
    workspace.onWillDeleteFiles(
      each((folder, { files }) => folder.filesGoing(files)),
    ),
    workspace.onWillCreateFiles(
      each((folder, { files }) => folder.filesGoing(files)),
    ),
    workspace.onWillRenameFiles(
      each((folder, { files }) =>
        folder.filesGoing(files.map(({ newUri }) => newUri)),
      ),
    ),
    workspace.onDidSaveTextDocument(
      each((folder, doc) => folder.documentSaved(doc)),
    ),
    workspace.onDidCloseTextDocument(
      each((folder, doc) => folder.documentClosed(doc)),
    ),
    onHomeNames(renamed),
    workspace.onDidChangeWorkspaceFolders(() => {
      showContext();
      followNames();
    }),
    workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("spook.configurationFolder.hideSystemFiles")
      )
        for (const folder of folders.values()) folder.systemFilesChanged();
    }),
    window.onDidChangeWindowState(
      each((folder, { focused }) => folder.windowFocused(focused)),
    ),
    new Disposable(each((folder) => folder.dispose())),
  );

  return {
    update,

    // A file of the connected home, also without its folder in the Explorer.
    fileOf(path: string) {
      const remote = current();
      if (
        !remote ||
        remote.home === studioHome ||
        !workspace.isTrusted ||
        !can(remote, "editor.folder")
      )
        return;
      return Uri.joinPath(configurationRoot(context, remote), path);
    },

    // For what reads a whole configuration.
    home: {
      list: async (uri) => at(uri).list(uri),
      known: (uri) => folderAt(uri)?.known(uri),
      // They are of the same home.
      lookAhead: async (uris, signal) => at(uris[0]).lookAhead(uris, signal),
      read: async (uris, limit, signal) =>
        at(uris[0]).readTogether(uris, limit, signal),
    } satisfies HomeFolder,

    // Disconnect keeps unsaved text for the next sign-in, also of a home that
    // is not connected now.
    unsaved: (home?: string) =>
      [...folders.values()].some(
        (folder) => (!home || folder.home === home) && folder.unsaved(),
      ),
  };
}
