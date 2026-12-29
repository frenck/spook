import {
  commands,
  EventEmitter,
  type ExtensionContext,
  ThemeIcon,
  TreeItem,
  TreeItemCollapsibleState,
  type Uri,
  window,
  workspace,
} from "vscode";

import type { Away } from "../../../connection/away.ts";
import { homeName, onHomeNames } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { setContext } from "../../../context-key.ts";
import { countText, t } from "../../../i18n.ts";
import { accessible } from "../../accessibility.ts";
import {
  type Draft,
  type EditorAPI,
  identity,
  isDraftOf,
} from "../../drafts/draft.ts";
import { affectsDraft } from "../../drafts/incoming.ts";
import type { LocalDraft } from "../../drafts/restore.ts";
import { selectedRow } from "../../selected-row.ts";
import type { DraftFiles } from "../draft-files.ts";
import { rowPreview } from "../preview.ts";
import { revisionAnswers } from "./answers.ts";
import { draftGroups } from "./model.ts";
import { monitorDrafts } from "./monitor.ts";
import { blockedOriginal, checkRevisions } from "./revisions.ts";

type Home = ReturnType<typeof draftGroups>[number];
type Row = Home["children"][number];

export function registerLocalDrafts(
  context: ExtensionContext,
  files: Pick<
    DraftFiles,
    "localChanges" | "lookup" | "reopenLocal" | "onDraftChange"
  >,
  current: () => Remote | undefined,
  api: Pick<EditorAPI, "open">,
  {
    away,
    keptInBrowser,
  }: { away: () => Away | undefined; keptInBrowser: boolean },
) {
  const change = new EventEmitter<Row[] | undefined>();
  let generation = 0;
  const answers = revisionAnswers();
  const collapsed = new Set<string>();
  let found: LocalDraft[] = [];
  let missing = false;
  let listed = false;
  let groups: Home[] = [];
  let layout: string | undefined;
  let cache = new Map<string, LocalDraft | null>();
  // The drafts of the open tabs. A tab that closes takes its own along.
  const openDrafts = new Map<string, Draft>();
  let rows = new Map<number, Row>();
  let next = 0;
  const handles = new WeakMap<Row, number>();
  // The same draft keeps its handle. VS Code shows a new list a moment after it
  // is made, and what the person selects until then has to work as well.
  const known = new Map<string, number>();
  const preview = rowPreview();
  const view = window.createTreeView<Home | Row>("spook.localChanges", {
    treeDataProvider: {
      onDidChangeTreeData: change.event,
      getChildren(node) {
        if (!node) return groups;
        if (!("children" in node)) return [];

        // VS Code only asks this once it has the homes.
        if (!listed) {
          listed = true;
          explain();
        }
        return node.children;
      },
      getTreeItem(node) {
        if ("children" in node) {
          const item = new TreeItem(
            node.label,
            TreeItemCollapsibleState.Expanded,
          );
          // Open or closed, also under another name.
          item.id = "home:" + node.home;
          item.iconPath = new ThemeIcon("home");
          item.description = [
            node.home === current()?.home ? t("Connected") : "",
            node.children.length,
          ]
            .filter(Boolean)
            .join(" · ");
          item.accessibilityInformation = accessible(
            node.label,
            node.home === current()?.home ? t("Connected") : t("Offline"),
            countText(
              node.children.length,
              "{0} local draft",
              "{0} local drafts",
            ),
          );
          return item;
        }
        const { entry } = node;
        const item = new TreeItem(node.label);
        item.id = entry.id;
        item.description = node.description;
        item.tooltip = node.detail;
        item.accessibilityInformation = accessible(
          node.label,
          node.identifier,
          node.spoken,
          !entry.key.startsWith("new:") &&
            entry.hasOriginal === false &&
            t("No local original"),
          node.asked,
        );
        item.iconPath = new ThemeIcon(
          entry.creationPending ||
            node.revisionState === "changed" ||
            blockedOriginal(node.revisionState)
            ? "warning"
            : entry.dirty
              ? "circle-filled"
              : "edit",
        );
        item.contextValue = entry.key.startsWith("new:")
          ? "spook.newLocal"
          : entry.hasOriginal
            ? "spook.changedLocal"
            : "spook.recoveredLocal";
        if (
          current()?.home === entry.home &&
          !entry.key.startsWith("new:") &&
          !blockedOriginal(node.revisionState)
        )
          item.contextValue +=
            node.revisionState === "changed" ? ".conflict" : ".connected";
        item.command = {
          command: "spook.reopenLocal",
          title: t("Open Local Draft"),
        };
        return item;
      },
    },
  });
  const monitor = monitorDrafts(
    () => files.localChanges(cache),
    ({ found: drafts, unreadable }) => {
      found = drafts;
      const remote = current();
      answers.changeHome((remote ?? away())?.home, remote);
      view.description = found.length ? String(found.length) : undefined;
      // Drafts that could not be read are still there, so the number stays.
      if (found.length || !unreadable) view.badge = badge(found.length);
      missing = unreadable;
      explain();
      show();
      void askQuietly();
    },
  );
  // After any message, VS Code hides the list while it opens for the first
  // time, and the focus is lost. So wait until the person can read it, and with
  // drafts until they are in the list.
  function explain() {
    if (!view.visible) return;
    if (missing)
      view.message = t(
        "Some recovery copies could not be read. Refresh to retry or choose Open Local Draft… to review missing copies.",
      );
    else if (!found.length)
      view.message = t("No local drafts in this workspace.");
    else
      view.message =
        keptInBrowser && listed
          ? t(
              "These drafts are kept in this browser. Save them before you reinstall or update the app.",
            )
          : undefined;
  }
  function show() {
    const connected = current()?.home;
    const fresh = draftGroups(
      found,
      (current() ?? away())?.home,
      answers.about(found),
      !current(),
    );
    const order = JSON.stringify([
      connected,
      fresh.map(({ home, label, children }) => [
        home,
        label,
        children.map(({ entry }) => entry.id),
      ]),
    ]);

    // VS Code forgets all rows while it reads a new list, and what the person
    // selects in an open menu then does nothing. So the same drafts in the same
    // order keep their rows, and only what they say changes.
    if (order === layout) {
      const kept = groups.flatMap(({ children }) => children);
      fresh
        .flatMap(({ children }) => children)
        .forEach((row, index) =>
          Object.assign(kept[index], { revisionState: undefined }, row),
        );
      change.fire(kept);
      return;
    }

    layout = order;
    groups = fresh;
    rows = new Map();
    for (const group of groups)
      for (const row of group.children) {
        const handle = known.get(row.entry.id) ?? ++next;
        known.set(row.entry.id, handle);
        handles.set(row, handle);
        rows.set(handle, row);
      }
    change.fire(undefined);
  }
  function badge(value: number) {
    if (!value) return;
    const tooltip = countText(
      value,
      "{0} draft is not in Home Assistant yet",
      "{0} drafts are not in Home Assistant yet",
    );
    return { value, tooltip };
  }
  // Ask about the drafts the person can see, once for each connection. They did
  // not ask for this, so it has no progress, and a home that does not answer
  // leaves everything as it was.
  async function askQuietly() {
    const remote = current();
    // A home that is still starting may not have loaded its items yet.
    if (!remote || remote.starting || !view.visible) return;
    const visible = groups
      .filter(({ home }) => !collapsed.has(home))
      .flatMap(({ children }) => children.map(({ entry }) => entry));
    const entries = answers.unasked(visible);
    if (!entries.length) return;

    const at = Date.now();
    answers.asking(entries);
    const states = await checkRevisions(
      remote,
      entries,
      api,
      () => remote === current(),
    );
    for (const [id, state] of states)
      if (state === "unavailable") states.delete(id);
    if (!states.size) return;
    answers.take(entries, states, at);
    show();
  }
  async function check() {
    const remote = current();
    if (!remote) return;
    if (!view.visible)
      await commands.executeCommand("spook.localChanges.focus");
    if (current() !== remote) return;
    const request = ++generation;
    const valid = () => request === generation && remote === current();
    const fresh = new Map<string, LocalDraft | null>();
    try {
      await window.withProgress(
        { location: { viewId: "spook.localChanges" } },
        async () => {
          const { found } = await files.localChanges(fresh);
          if (!valid()) return;
          const at = Date.now();
          answers.asking(found);
          const result = await checkRevisions(remote, found, api, valid);
          if (!valid()) return;
          cache = fresh;
          answers.take(found, result, at);
          monitor.refresh();
          if (!result.size)
            window.setStatusBarMessage(
              t("No existing drafts to check for {0}.", homeName(remote)),
              4000,
            );
        },
      );
    } catch {
      if (valid())
        void window.showWarningMessage(
          t("Could not check the local drafts. Try again."),
        );
    }
  }
  // Another window may have changed the drafts that this one has read before.
  function reread() {
    cache = new Map();
    monitor.refresh();
  }
  function changed(uri: Uri) {
    if (uri.scheme !== "spook") return;
    const draft = files.lookup(uri);
    if (draft) openDrafts.set(uri.toString(), draft);
    // It can be a draft that was read after its tab closed.
    else cache = new Map();
    monitor.changed();
  }
  // Reading all the others again asks the keychain for every item that the
  // person ever opened here.
  async function closed(uri: Uri) {
    if (uri.scheme !== "spook") return;
    const draft = openDrafts.get(uri.toString());
    openDrafts.delete(uri.toString());
    const id = draft && (await identity(draft.home, draft.ref.kind, draft.key));
    // A list that is being made goes on with the old one.
    cache = new Map(id ? cache : undefined);
    if (id) cache.delete(id);
    monitor.changed();
  }
  async function open(
    selected: Home | Row | undefined,
    action?:
      | "revertLocal"
      | "compareDocument"
      | "resolveChanges"
      | "duplicateDocument",
  ) {
    if (!selected || "children" in selected) return;
    const handle = handles.get(selected);
    const row = handle === undefined ? undefined : rows.get(handle);
    if (!row) return;
    try {
      const { entry } = row;
      if (action === "duplicateDocument" && entry.key.startsWith("new:"))
        return;
      const remoteAction = action === "resolveChanges";
      const remote = current();
      if (
        remoteAction &&
        (!remote ||
          remote.home !== entry.home ||
          entry.key.startsWith("new:") ||
          blockedOriginal(row.revisionState))
      )
        return;
      const doc = await files.reopenLocal(entry);
      const valid = () => {
        const draft = files.lookup(doc.uri);
        return (
          (!remoteAction || current() === remote) &&
          !doc.isClosed &&
          isDraftOf(draft, entry) &&
          (doc.isDirty || !!draft?.snapshot)
        );
      };
      if (!valid()) return monitor.refresh();
      if (!action)
        return await preview(entry.id, (preview) =>
          Promise.resolve(window.showTextDocument(doc, { preview })),
        );
      await window.showTextDocument(doc, { preview: false });
      // Reuse the normal document commands, including their busy and confirmation checks.
      if (valid() && window.activeTextEditor?.document === doc)
        await commands.executeCommand("spook." + action, doc.uri);
    } catch {
      void window.showWarningMessage(
        t("Could not reopen this local draft. Refresh the list and try again."),
      );
      monitor.refresh();
    }
  }
  context.subscriptions.push(
    view,
    change,
    monitor,
    onHomeNames(show),
    { dispose: () => generation++ },
    view.onDidChangeVisibility(({ visible }) => {
      if (visible) reread();
    }),
    view.onDidCollapseElement(({ element }) => {
      if ("children" in element) collapsed.add(element.home);
    }),
    view.onDidExpandElement(({ element }) => {
      if (!("children" in element)) return;
      collapsed.delete(element.home);
      void askQuietly();
    }),
    // How long ago something was goes on while the person is not looking.
    window.onDidChangeWindowState(({ focused }) => {
      if (focused && view.visible && found.length) show();
    }),
    files.onDraftChange(changed),
    workspace.onDidChangeTextDocument(({ document }) => changed(document.uri)),
    workspace.onDidOpenTextDocument((doc) => changed(doc.uri)),
    workspace.onDidSaveTextDocument((doc) => changed(doc.uri)),
    workspace.onDidCloseTextDocument((doc) => void closed(doc.uri)),
    commands.registerCommand("spook.showLocalChanges", async () => {
      await setContext("spook.panelAvailable", true);
      await commands.executeCommand("spook.localChanges.focus");
    }),
    commands.registerCommand("spook.checkDraftRevisions", check),
    commands.registerCommand("spook.resolveLocalDraft", (row: Row) =>
      open(row, "resolveChanges"),
    ),
    commands.registerCommand("spook.refreshLocalChanges", reread),
    commands.registerCommand("spook.reopenLocal", async () =>
      open(await selectedRow(view)),
    ),
    commands.registerCommand("spook.compareLocalDraft", (row: Row) =>
      open(row, "compareDocument"),
    ),
    commands.registerCommand("spook.duplicateLocalDraft", (row: Row) =>
      open(row, "duplicateDocument"),
    ),
    commands.registerCommand("spook.discardLocalDraft", (row: Row) =>
      open(row, "revertLocal"),
    ),
  );
  // The badge counts from the start, also when the person never opens this
  // view.
  monitor.refresh();
  return {
    refresh() {
      monitor.refresh();
    },
    incoming(type: string, event: unknown) {
      const affected = found.filter(
        ({ home, ref, key }) =>
          home === current()?.home &&
          affectsDraft(type, event, { kind: ref.kind, ref, key }),
      );
      if (!affected.length) return;
      answers.askAgain(affected);
      monitor.changed();
    },
  };
}
