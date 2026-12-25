import {
  commands,
  EventEmitter,
  type ExtensionContext,
  ThemeIcon,
  TreeItem,
  window,
  workspace,
} from "vscode";

import { type Away, wasState } from "../../connection/away.ts";
import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { accessible } from "../accessibility.ts";
import { sidebarVoice, tellAway } from "../away-notice.ts";
import type { ResolveSource } from "../completion/source.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { entityTree } from "../explore/tree/entity-tree.ts";
import { focusedTreeItem } from "../focused-tree-item.ts";
import {
  decodedTemplate,
  sectionText,
  selectedTemplate,
} from "../templates/decoded.ts";
import { matchesInspection } from "../templates/inspection-target.ts";
import { type Running, templateRunner } from "./running.ts";
import {
  canWatch,
  type Kept,
  limit,
  plainName,
  type TemplatePin,
  templatePins,
} from "./storage.ts";

type Entities = ReturnType<typeof entityTree>;
type Template = Running & TemplatePin;
type Row = ReturnType<Entities["watchPins"]>[number] | Template;

export function registerWatch(
  context: ExtensionContext,
  current: () => Remote | undefined,
  tree: Entities,
  resolve: ResolveSource,
  hasFolders: () => boolean = () => false,
) {
  const changes = new EventEmitter<Row[] | undefined>();
  const templates = new Set<Template>();
  const pins = templatePins(context.secrets);
  const runner = templateRunner(tell);
  let active: Remote | undefined;
  let away: Away | undefined;
  let loaded: Promise<void> | undefined;
  let trouble: Kept["trouble"];
  // Only the newest list counts: a change here is newer than a read that
  // started before it.
  let changed = 0;
  let reads = 0;
  let visit = {};
  // The rows VS Code asked for last.
  let shown: Row[] = [];

  // Another account did not agree to send this one in its own name.
  function foreign({ accounts }: Template) {
    const account = active?.account;
    return !!account && !accounts?.includes(account);
  }

  function held(row: Template) {
    return !!row.paused || foreign(row);
  }

  function summary(row: Template) {
    if (row.paused) return t("Paused");
    if (foreign(row)) return t("Paused · Added with another account");
    if (row.result)
      return [
        wasState(row.result.description, !!row.past),
        row.heavy && t("Once a minute"),
      ]
        .filter(Boolean)
        .join(" · ");
    return away ? t("Disconnected") : t("Connecting…");
  }

  function details(row: Template) {
    const lines = held(row)
      ? [t("Resume to send this template to Home Assistant.")]
      : [
          row.result?.tooltip,
          row.heavy === "slow" &&
            t("This template takes long, so it runs once a minute."),
          row.heavy === "everything" &&
            t(
              "This template listens to everything, so it runs once a minute at most.",
            ),
        ];
    // A name does not say what it sends.
    return [...lines, display(row.template, 1000)].filter(Boolean).join("\n\n");
  }

  const view = window.createTreeView<Row>("spook.watch", {
    treeDataProvider: {
      onDidChangeTreeData: changes.event,
      getParent: () => undefined,
      getChildren: (row) => (row ? [] : (shown = listed())),
      async getTreeItem(row) {
        if ("template" in row) {
          if (!templates.has(row)) return new TreeItem(t("Disconnected"));
          const item = new TreeItem(row.name ?? display(row.template));
          const description = summary(row);
          item.description = description;
          item.tooltip = details(row);
          item.iconPath = new ThemeIcon(held(row) ? "debug-pause" : "code");
          item.contextValue = held(row)
            ? "spook.watchPaused"
            : "spook.watchTemplate";
          // A row without a name shows its source. That can be private, and is
          // no pleasure to listen to, so announce its position instead. And
          // only the visible summary, never the details.
          item.accessibilityInformation = accessible(
            row.name ?? t("Template {0}", [...templates].indexOf(row) + 1),
            row.name && t("Template"),
            /\{[{%#]/.test(description) ? t("Rendered text") : description,
            held(row) ? t("Resume Template Watch") : t("Pause Template Watch"),
          );
          return item;
        }
        const item = await tree.watchItem(
          row,
          workspace.isTrusted && hasFolders(),
        );
        const id = tree.selected(row);
        if (!id || !active || !reachable(active))
          return new TreeItem(t("Disconnected"));
        const domain = id.split(".")[0];
        item.contextValue =
          item.contextValue === "spook.watched.managed" &&
          (domain === "automation" || domain === "script") &&
          can(active, `${domain}.open`)
            ? "spook.watchPin.managed"
            : item.contextValue === "spook.watched.yaml" &&
                workspace.isTrusted &&
                hasFolders()
              ? "spook.watchPin.yaml"
              : "spook.watchPin";
        const { states } = tree.watched;
        const status = tree.watched.status();
        // A watch that was added while the home is away has no state yet.
        const waiting = status === "past" && !states().has(id);
        const readable = !waiting && (status === "live" || status === "past");
        const reason = waiting ? t("Disconnected") : t(status);
        if (!readable) item.description = reason;
        const name =
          typeof item.label === "string" ? item.label : item.label?.label;
        item.accessibilityInformation = accessible(
          readable
            ? item.accessibilityInformation?.label
            : accessible(name, name !== id && id, reason).label,
          item.command?.title,
          item.contextValue !== "spook.watchPin" && t("Open Definition"),
        );
        return item;
      },
    },
  });

  const voice = sidebarVoice(
    view,
    2,
    () => templates.size > 0 || tree.watchPins().length > 0,
  );

  function listed(): Row[] {
    return [...tree.watchPins(), ...templates];
  }

  // Renew only the rows when none came or went. VS Code forgets all of them
  // while it renews the whole list, and Remove chosen right then has no row.
  function tell() {
    const rows = listed();
    const same =
      rows.length > 0 &&
      rows.length === shown.length &&
      rows.every((row, i) => row === shown[i]);
    changes.fire(same ? rows : undefined);
  }

  // Watches are kept here, so most changes do not need the home.
  function reachable(remote: Remote) {
    return !!away || remote === current();
  }

  function redraw() {
    const status = tree.watched.ids().length
      ? tree.watched.status()
      : undefined;
    view.description = [active?.name, status && status !== "past" && t(status)]
      .filter(Boolean)
      .join(" · ");
    voice.say(
      trouble
        ? trouble === "read"
          ? t(
              "Your template watches could not be read. What you add now lasts until you close this window.",
            )
          : t(
              "VS Code could not store your template watches. Changes last until you close this window.",
            )
        : active && !status && !templates.size
          ? t(
              "Right-click an automation or script and choose Add to Watch, or watch an entity or template from the editor.",
            )
          : undefined,
    );
    tell();
  }

  // Only while somebody can see it, and in the home it belongs to.
  function follow(row: Template) {
    const remote = active;
    if (held(row)) return runner.forget(row);
    // Nothing runs while the home is away, and what is there stays.
    if (away || !remote || remote !== current() || !workspace.isTrusted) return;
    if (view.visible) runner.start(row, remote.client);
    else runner.halt(row);
  }

  // Keep live subscriptions attached to the rows that stay.
  function show(kept: Kept) {
    const before = new Map([...templates].map((row) => [row.template, row]));
    trouble = kept.trouble;
    templates.clear();
    for (const { template, name, paused, accounts } of kept.pins) {
      const row: Template = before.get(template) ?? { template };
      before.delete(template);
      Object.assign(row, { name, paused, accounts });
      templates.add(row);
    }
    for (const row of before.values()) runner.forget(row);
    for (const row of templates) follow(row);
    redraw();
  }

  async function read(remote: Remote) {
    const mine = ++reads;
    const before = changed;
    const kept = await pins.list(remote.home);
    if (mine === reads && before === changed) show(kept);
  }

  // The list as another window left it.
  function reread() {
    if (loaded && active) void read(active);
  }

  async function change(edit: Parameters<typeof pins.change>[1]) {
    if (!active) return;
    const mine = ++changed;
    const here = visit;
    const kept = await pins.change(active.home, edit, () => here === visit);
    if (kept && mine === changed) show(kept);
  }

  // Changes one row, when it is still there.
  async function changeRow(
    row: Template,
    edit: (pin: TemplatePin) => TemplatePin | undefined,
  ) {
    let found = false;
    await change((pins) => {
      const pin = pins.find(({ template }) => template === row.template);
      found = !!pin;
      const next = pin && edit(pin);
      return next && pins.map((item) => (item === pin ? next : item));
    });
    return found;
  }

  function eligible(row?: Row): row is Template {
    return (
      !!row &&
      typeof row === "object" &&
      "template" in row &&
      templates.has(row) &&
      !!active &&
      reachable(active) &&
      workspace.isTrusted
    );
  }

  async function rename(row: Template) {
    const here = visit;
    const previous = row.name;
    const name = await window.showInputBox({
      title: t("Rename Template Watch"),
      value: previous,
      prompt: t("Leave this empty to show the template instead."),
      placeHolder: t("Hallway lights"),
      validateInput: (value) =>
        value.trim() && !plainName(value)
          ? t("Enter a plain name of up to 64 characters.")
          : undefined,
    });
    if (name === undefined || here !== visit) return;
    if (name.trim() === (previous ?? "")) return;

    let elsewhere = false;
    const found = await changeRow(row, (pin) => {
      elsewhere = pin.name !== previous;
      if (!elsewhere) return { ...pin, name: name.trim() || undefined };
    });
    if (here !== visit) return;
    if (!found)
      void window.showInformationMessage(
        t("This template watch was removed elsewhere."),
      );
    else if (elsewhere)
      void window.showInformationMessage(
        t(
          "This template watch was renamed elsewhere. Review its new name and try again.",
        ),
      );
  }

  async function resume(row?: Row) {
    if (!eligible(row) || !held(row)) return;
    const account = active?.account;
    await changeRow(row, (pin) => agreed(pin, account));
  }

  // The yes is from whoever was signed in at that moment.
  function agreed(
    { paused: _, accounts = [], ...pin }: TemplatePin,
    account?: string,
  ): TemplatePin {
    if (!account) return { ...pin, accounts };
    const others = accounts.filter((id) => id !== account);
    return { ...pin, accounts: [...others, account].slice(-10) };
  }

  async function pause(row?: Row) {
    if (!eligible(row) || held(row)) return;
    // Stop first. Storing it can wait for something else.
    row.paused = true;
    runner.forget(row);
    redraw();
    await changeRow(row, (pin) => ({ ...pin, paused: true }));
  }

  function visibility() {
    tree.watchVisible(view.visible);
    if (view.visible && active && !away && workspace.isTrusted)
      loaded ??= read(active);
    for (const row of templates) follow(row);
    redraw();
  }

  function tellFull() {
    void window.showInformationMessage(
      t("Remove a template before watching more than 10."),
    );
  }

  async function addTemplate(guard?: unknown) {
    const editor = window.activeTextEditor;
    const remote = active;
    if (away) return tellAway(away);
    if (!remote || remote !== current() || !workspace.isTrusted) return;
    if (!editor || /(?:^|\/)secrets\.ya?ml$/i.test(editor.document.uri.path)) {
      void window.showInformationMessage(
        t(
          "Open a template in an item from Home or a linked configuration file.",
        ),
      );
      return;
    }
    const { document, selection } = editor;
    const startOffset = document.offsetAt(selection.start);
    const endOffset = document.offsetAt(selection.end);
    const version = document.version;
    if (document.isClosed || !matchesInspection(editor, guard)) return;
    const source = await resolve(document, startOffset);
    const valid = () =>
      active === remote &&
      remote === current() &&
      workspace.isTrusted &&
      !document.isClosed &&
      document.version === version &&
      editor.document === document &&
      (!source || source.current()) &&
      window.activeTextEditor === editor &&
      selection.isEqual(editor.selection);
    if (!valid()) return;
    if (!source?.data) {
      void window.showInformationMessage(
        t("Connect to the home linked to this document."),
      );
      return;
    }
    const offset = startOffset - source.start;
    const end = endOffset - source.start;
    const yaml = sectionText(source, document);
    const text = selection.isEmpty
      ? decodedTemplate(yaml, offset)?.value
      : selectedTemplate(yaml, offset, end);
    if (!canWatch(text)) {
      void window.showInformationMessage(
        t(
          "Select a template or place the cursor inside one. Watch accepts up to 4096 characters without secrets.",
        ),
      );
      return;
    }
    await (loaded ??= read(remote));
    if (!valid()) return;
    const existing = [...templates].find((row) => row.template === text);
    if (existing) await resume(existing);
    else {
      if (templates.size >= limit) return tellFull();
      const choice = await window.showInformationMessage(
        t(
          "Send this template to {0} while Watch is visible?",
          homeName(remote),
        ),
        {
          modal: true,
          detail:
            (selection.isEmpty
              ? t("Watch uses the entire YAML value.") + " "
              : "") +
            t(
              "It stays in Watch until you remove it or sign out. VS Code keeps its text with your other secrets, so it goes on after a restart. If VS Code cannot keep secrets here, it lasts until you close this window.",
            ),
        },
        t("Watch"),
      );
      if (!choice || !valid()) return;

      let full = false;
      await change((pins) => {
        const pin = agreed(
          pins.find((item) => item.template === text) ?? { template: text },
          remote.account,
        );
        // Another window can have added it during the question.
        if (pins.some((item) => item.template === text))
          return pins.map((item) => (item.template === text ? pin : item));
        full = pins.length >= limit;
        return full ? undefined : [...pins, pin];
      });
      if (full) return tellFull();
    }
    await commands.executeCommand("spook.watch.focus");
  }

  async function move(row: Row | undefined, direction: -1 | 1) {
    const remote = active;
    if (
      !remote ||
      !reachable(remote) ||
      !workspace.isTrusted ||
      !row ||
      typeof row !== "object"
    )
      return;
    try {
      if (!("template" in row)) {
        const id = tree.selected(row);
        if (id && tree.watchPins().includes(row))
          await tree.watched.move(id, direction);
        return;
      }
      if (!eligible(row)) return;
      await change((pins) => {
        const from = pins.findIndex((pin) => pin.template === row.template);
        const to = from + direction;
        if (from < 0 || !pins[to]) return;
        const moved = [...pins];
        [moved[from], moved[to]] = [pins[to], pins[from]];
        return moved;
      });
    } catch {
      if (active === remote && current() === remote)
        void window.showErrorMessage(
          t(
            "Could not move this watch. Check the current order and try again.",
          ),
        );
    }
  }

  async function remove(row?: Row) {
    const remote = active;
    if (!row || typeof row !== "object" || !remote || !reachable(remote))
      return;
    if ("template" in row) {
      if (eligible(row))
        await change((pins) =>
          pins.filter((pin) => pin.template !== row.template),
        );
      return;
    }
    const id = tree.selected(row);
    if (!id || !tree.watchPins().includes(row)) return;
    try {
      await tree.watched.toggle(id, true);
    } catch {
      if (remote === current())
        void window.showErrorMessage(t("Could not remove this watch."));
    }
  }

  function clear() {
    active = away = undefined;
    loaded = trouble = undefined;
    changed++;
    visit = {};
    for (const row of templates) runner.forget(row);
    templates.clear();
  }

  function refreshLinks() {
    if (view.visible && tree.watchPins().length) tell();
  }

  context.subscriptions.push(
    workspace.onDidChangeWorkspaceFolders(refreshLinks),
    view,
    voice,
    changes,
    tree.watchChanges(redraw),
    view.onDidChangeVisibility(visibility),
    workspace.onDidGrantWorkspaceTrust(visibility),
    pins.onChange(reread),
    commands.registerCommand("spook.watchTemplate", addTemplate),
    commands.registerCommand("spook.renameWatchTemplate", async (row?: Row) => {
      const item = row ?? (await focusedTreeItem(view));
      if (!item || !workspace.isTrusted) return;
      if ("template" in item) {
        if (eligible(item)) await rename(item);
      } else if (tree.selected(item)) {
        await commands.executeCommand("spook.renameRegistryItem", item);
      }
    }),
    commands.registerCommand("spook.pauseWatchTemplate", pause),
    commands.registerCommand("spook.resumeWatchTemplate", resume),
    commands.registerCommand("spook.moveWatchUp", (row?: Row) => move(row, -1)),
    commands.registerCommand("spook.moveWatchDown", (row?: Row) =>
      move(row, 1),
    ),
    commands.registerCommand("spook.removeWatch", remove),
    { dispose: clear },
  );
  return {
    refreshLinks,
    update(remote?: Remote, lost?: Away) {
      if (lost && active?.home === lost.home) {
        away = lost;
        for (const row of templates) runner.lose(row);
        redraw();
        return;
      }

      if (active?.home !== remote?.home) clear();
      else if (active !== remote) {
        // What could not be read before gets another try.
        if (trouble) loaded = undefined;
        for (const row of templates) runner.lose(row);
      }
      active = remote;
      away = undefined;
      visibility();
    },
  };
}
