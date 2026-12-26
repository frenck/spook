import {
  commands,
  type ExtensionContext,
  MarkdownString,
  Range,
  StatusBarAlignment,
  type TextDocument,
  TextDocumentSaveReason,
  Uri,
  window,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { setContext } from "../../context-key.ts";
import { listText, t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { accessible } from "../accessibility.ts";
import { projectPath } from "../configuration/paths.ts";
import type { Project } from "../configuration/project.ts";
import { nameOf } from "../configuration-folder/listings.ts";
import { shorten } from "../drafts/shorten.ts";
import { type ReloadTarget, serviceOf } from "./reloads.ts";
import { type Need, needed, savedFiles } from "./saved-files.ts";
import {
  isMacroFile,
  macroWay,
  type ParsedFile,
  type Parts,
  readSaved,
  readsFile,
  savedParts,
  type Way,
} from "./saved-parts.ts";
import { reloadsOffered } from "./services.ts";

export type HomeFiles = {
  // Only for a file that certainly is in the configuration of the connected
  // home. Anything less certain gets no answer.
  folder(uri: Uri): WorkspaceFolder | undefined;
  project(
    folder: WorkspaceFolder,
  ): Promise<{ data: Project; current(): boolean } | undefined>;
};

type Actions = {
  reload(services: string[]): Promise<void>;
  choose(): Promise<void>;
  restart(): Promise<void>;
};

type Save = {
  uri: Uri;
  folder: WorkspaceFolder;
  before: string | undefined;
  after: string;
};

type Hearing = {
  remote: Remote;
  stop?: () => void;
};

// Auto Save writes at every pause. Wait for a longer one, so the message is
// not about half a line.
const pause = { save: 300, autoSave: 3_000 };
const attempts = 5;
// How long a home gets to stop after the person asked it to restart.
const stopping = 300_000;
const namesShown = 2;

// Says that Home Assistant did not read a saved file yet, next to where the
// save lands, until it did. It never reloads by itself.
export function savedReload(
  context: ExtensionContext,
  current: () => Remote | undefined,
  home: HomeFiles,
  actions: Actions,
) {
  const status = window.createStatusBarItem(
    "spook.reload",
    StatusBarAlignment.Left,
    87,
  );
  status.name = t("Spook saved files to reload");

  const files = savedFiles();
  // What a file said when it was last the same as on the home.
  const texts = new WeakMap<TextDocument, string>();
  const automatic = new WeakSet<TextDocument>();
  // VS Code calls a file clean just before it says that it was saved.
  const saving = new WeakSet<TextDocument>();
  const queue = new Map<string, Save>();
  const errors = new Map<string, Range>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settling = false;
  let tries = 0;

  let owner: string | undefined;
  // After a dropped connection there is no telling what the home read
  // meanwhile.
  let dropped = false;
  let need: Need | undefined;
  let busy = false;
  let offered:
    | { remote: Remote; targets: Promise<ReloadTarget[] | undefined> }
    | undefined;
  let targets: ReloadTarget[] | undefined;
  let hearing: Hearing | undefined;
  let waiting = false;
  let restartAsked: number | undefined;
  // What the status bar says now, so it only changes for something new.
  let shown: string | undefined;

  function remember(doc: TextDocument) {
    if (!doc.isDirty && home.folder(doc.uri)) texts.set(doc, doc.getText());
  }

  function opened(doc: TextDocument) {
    remember(doc);
    if (texts.has(doc) || !home.folder(doc.uri)) return;
    // Typing that VS Code kept from before. The file still has the old text.
    void workspace.fs.readFile(doc.uri).then(
      (bytes) => {
        if (!texts.has(doc)) texts.set(doc, new TextDecoder().decode(bytes));
      },
      () => undefined,
    );
  }

  function schedule(delay: number) {
    clearTimeout(timer);
    timer = setTimeout(() => void settle(), delay);
  }

  function saved(doc: TextDocument) {
    saving.delete(doc);
    const folder = home.folder(doc.uri);
    if (!folder) return;
    const path = projectPath(folder, doc.uri);
    if (!/\.ya?ml$/i.test(path) && !isMacroFile(path)) return;

    const before = texts.get(doc);
    const after = doc.getText();
    texts.set(doc, after);
    if (before === after) return;

    const key = doc.uri.toString();
    const waiting = queue.get(key);
    queue.set(key, {
      uri: doc.uri,
      folder,
      before: waiting ? waiting.before : before,
      after,
    });
    tries = 0;
    dropped = false;
    schedule(automatic.has(doc) ? pause.autoSave : pause.save);
  }

  async function settle() {
    if (settling) return schedule(pause.save);
    settling = true;
    try {
      for (const [key, save] of [...queue]) {
        // One that could not be read now can be there the next time.
        const known = await take(key, save).catch(() => false);
        // A newer save of the same file is still to come.
        if (known && queue.get(key) === save) queue.delete(key);
      }
    } finally {
      settling = false;
    }
    // A person who types on makes the configuration out of date all the time.
    if (queue.size && ++tries < attempts) schedule(pause.autoSave);
    else queue.clear();
    await update();
  }

  // Says false when the configuration changed while it was read.
  async function take(key: string, { uri, folder, before, after }: Save) {
    const path = projectPath(folder, uri);
    if (isMacroFile(path)) {
      files.save(key, macro(before), macro(after));
      return true;
    }

    const project = await home.project(folder);
    if (!project) return false;
    const { data } = project;
    const parts = (version: ParsedFile | undefined) =>
      version && version.error === undefined
        ? savedParts(data, path, version)
        : undefined;
    const next = readSaved(after);
    const { error } = next;
    if (error !== undefined && !readsFile(data, path)) return true;

    const previous = before === undefined ? undefined : readSaved(before);
    const [old, now] = await Promise.all([parts(previous), parts(next)]);
    if (!project.current() || home.folder(uri) !== folder) return false;
    errors.delete(key);
    if (error !== undefined) errors.set(key, positionOf(after, error));
    files.save(key, old, now);
    return true;
  }

  function macro(text: string | undefined): Parts | undefined {
    if (text === undefined) return;
    return new Map([["", { way: macroWay, says: text }]]);
  }

  // Without an answer, the person chooses between a reload and a restart.
  async function reloads(remote: Remote) {
    if (offered?.remote !== remote)
      offered = {
        remote,
        targets: reloadsOffered(remote).catch(() => undefined),
      };
    return offered.targets;
  }

  async function update() {
    const remote = current();
    const ways = files.ways();
    if (remote && ways.size) {
      targets = await reloads(remote);
      if (remote !== current()) return;
    }
    // While the person waited for this, more can have been saved or read.
    need = needed(files.ways(), targets && new Set(targets.map(serviceOf)));
    show();
    listen();
  }

  function show() {
    const broken = files.broken();
    const visible = !!broken || !!need;
    if (visible !== waiting) {
      waiting = visible;
      void setContext("spook.reloadWaiting", visible);
    }
    if (broken) return showError(Uri.parse(broken));
    if (!need) {
      shown = undefined;
      return status.hide();
    }

    const connected = !!current();
    const state = dropped
      ? t(
          "Saved. Home Assistant had not read it yet when the connection dropped.",
        )
      : t("Saved. Home Assistant has not read it yet.");
    const action = connected && actionText(need, namesShown);
    display(
      ["$(refresh) " + state, action].filter(Boolean).join(" "),
      [
        state,
        t("Saved files: {0}.", readableNames()),
        connected && actionText(need),
      ],
      connected ? "spook.reloadSaved" : undefined,
    );
  }

  // Without a button to reload. Home Assistant refuses all of it.
  function showError(uri: Uri) {
    const message = (limit: number) =>
      t(
        "Saved, but Home Assistant cannot read {0}. It has a YAML error.",
        shorten(nameOf(uri.path), limit),
      );
    display("$(error) " + message(40), [message(Infinity)], {
      title: t("Show the Error"),
      command: "vscode.open",
      arguments: [uri, { selection: errors.get(uri.toString()) }],
    });
  }

  function display(
    text: string,
    lines: (string | false | undefined)[],
    command: typeof status.command,
  ) {
    const content = JSON.stringify([text, lines, command]);
    if (content === shown) return;
    shown = content;

    const tooltip = new MarkdownString();
    tooltip.isTrusted = { enabledCommands: ["spook.dismissReload"] };
    for (const line of lines) if (line) tooltip.appendText(line + "\n\n");
    tooltip.appendMarkdown(
      `[${t("Dismiss This Message")}](command:spook.dismissReload)`,
    );
    status.text = text;
    status.tooltip = tooltip;
    status.command = command;
    status.accessibilityInformation = accessible(
      lines.filter(Boolean).join(" "),
    );
    status.show();
  }

  function actionText(need: Need, limit = Infinity) {
    if (need.kind === "restart") return t("Restart Home Assistant");
    if (need.kind === "either") return t("It needs a reload or a restart.");
    const labels = (targets ?? [])
      .filter((target) => need.services.includes(serviceOf(target)))
      .map(({ label }) => label);
    return labels.length > limit
      ? t("Reload {0} Parts", labels.length)
      : t("Reload {0}", listText(labels));
  }

  function readableNames() {
    return listText(files.keys().map((key) => nameOf(Uri.parse(key).path)));
  }

  async function act() {
    if (busy || !need) return;
    busy = true;
    try {
      if (need.kind === "reload") await actions.reload(need.services);
      else if (need.kind === "restart") await actions.restart();
      else await actions.choose();
    } finally {
      busy = false;
    }
  }

  function clear() {
    clearTimeout(timer);
    queue.clear();
    files.clear();
    errors.clear();
    need = undefined;
    dropped = false;
    restartAsked = undefined;
    show();
    listen();
  }

  // What a reload reads. A broad one takes everything along that can reload.
  function covers(service: string, chosen: boolean) {
    const all = service === "homeassistant.reload_all";
    return (way: Way) =>
      way === service ||
      (way !== "restart" && all) ||
      (way === "unknown" && chosen);
  }

  // Reloads from here, which say themselves when they are done.
  let own = 0;
  function reloading(target: ReloadTarget) {
    own++;
    const read = files.reading(covers(serviceOf(target), true));
    return (done: boolean) => {
      own--;
      read(done);
      if (done) void update();
    };
  }

  // The person can also reload from Home Assistant itself. Only listen while
  // there is something to hear about: every action of the home passes by here.
  function listen() {
    const remote = need || files.broken() ? current() : undefined;
    if (hearing?.remote === remote) return;
    hearing?.stop?.();
    hearing = undefined;
    if (!remote) return;

    const now: Hearing = { remote };
    hearing = now;
    void remote.client
      .subscribe("subscribe_events", { event_type: "call_service" }, (event) =>
        heard(remote, event),
      )
      .then(
        (stop) => {
          if (hearing === now) now.stop = stop;
          else stop();
        },
        () => undefined,
      );
  }

  function heard(remote: Remote, event: unknown) {
    if (remote !== current() || own) return;
    if (!mapping(event) || !mapping(event.data)) return;
    const { domain, service, service_data } = event.data;
    if (typeof domain !== "string" || typeof service !== "string") return;
    const name = domain + "." + service;
    // Home Assistant can still refuse it, and keep running with what it has.
    if (name === "homeassistant.restart") {
      restartAsked = Date.now();
      return;
    }
    // Saving one automation reloads only that one.
    if (service_data && Object.keys(service_data).length) return;
    if (!/\.reload(?:_|$)/.test(name)) return;
    files.reading(covers(name, false))();
    void update();
  }

  context.subscriptions.push(
    status,
    commands.registerCommand("spook.reloadSaved", act),
    commands.registerCommand("spook.dismissReload", clear),
    workspace.onDidOpenTextDocument(opened),
    workspace.onDidChangeTextDocument(({ document }) => {
      if (!saving.has(document)) remember(document);
    }),
    workspace.onWillSaveTextDocument(({ document, reason }) => {
      saving.add(document);
      if (reason === TextDocumentSaveReason.AfterDelay) automatic.add(document);
      else automatic.delete(document);
    }),
    workspace.onDidSaveTextDocument(saved),
    {
      dispose() {
        clearTimeout(timer);
        hearing?.stop?.();
      },
    },
  );

  return {
    reloading,

    restarting(accepted: boolean) {
      if (accepted || !current()) clear();
      else restartAsked = Date.now();
    },

    servicesChanged() {
      offered = undefined;
      if (files.ways().size) void update();
    },

    // The message keeps its place while a home is away, without a button. A
    // home that is starting read everything that was saved before.
    changeHome(remote: Remote | undefined, lost: Away | undefined) {
      const next = (remote ?? lost)?.home;
      const restarted =
        remote?.starting ||
        (!remote && restartAsked && Date.now() - restartAsked < stopping);
      if (next !== owner || restarted) clear();
      owner = next;
      dropped = waiting && (dropped || !remote);
      for (const doc of workspace.textDocuments)
        if (!texts.has(doc)) opened(doc);
      show();
      listen();
      if (remote && waiting) void update();
    },
  };
}

function positionOf(text: string, offset: number) {
  const before = text.slice(0, offset).split("\n");
  const line = before.length - 1;
  const column = before[line].length;
  return new Range(line, column, line, column);
}
