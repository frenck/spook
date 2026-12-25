import {
  CodeLens,
  commands,
  Disposable,
  EventEmitter,
  Hover,
  languages,
  QuickInputButtons,
  Range,
  ThemeIcon,
  ViewColumn,
  window,
  workspace,
  type ExtensionContext,
  type QuickInputButton,
  type QuickPickItem,
  type TextDocument,
  type Uri,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { agoText, t } from "../../i18n.ts";
import type { ResolveSource } from "../completion/source.ts";
import { hoverContents } from "../hover/hover-markdown.ts";
import { runTimestamp } from "../runs/trace-data.ts";
import { takingItsTime } from "../taking-its-time.ts";
import { templateHover } from "../templates/template-hover.ts";
import { isScratch, scratchScheme } from "./address.ts";
import { scratchChecks } from "./checks.ts";
import { example } from "./example.ts";
import { scratchFiles, scratchTabs, scratchUri } from "./files.ts";
import { origins, type Origin } from "./origin.ts";
import { resultPanel, type Home, type Subject } from "./panel.ts";
import { recordedSamples, type Sample } from "./samples.ts";
import {
  nameProblem,
  scratchStore,
  Unreadable,
  type Scratch,
} from "./store.ts";
import { templateToTry } from "./try.ts";

// Lets somebody choose a recorded run of the automation or script that a
// template is in.
export type PickRun = (
  remote: Remote,
  doc: TextDocument,
  offset: number,
  domain: "automation" | "script",
  valid: () => boolean,
) => Promise<Sample | undefined>;

type Host = Home & { resolve: ResolveSource; pick: PickRun };

type Row = QuickPickItem & { scratch: Scratch };

// What a scratch without a name is about, as short as it gets.
function firstLine(text: string) {
  const line = text
    .split("\n")
    .map((one) => one.trim())
    .find(Boolean);
  if (!line) return t("Empty");
  return line.length > 60 ? [...line].slice(0, 59).join("") + "…" : line;
}

const titleOf = ({ name, text }: Scratch) => name ?? firstLine(text);

export function registerScratchpad(
  context: ExtensionContext,
  { current, away, resolve, pick }: Host,
) {
  const store = scratchStore(context.secrets, context.globalState, {
    onLost: () =>
      void window.showWarningMessage(
        t(
          "VS Code did not keep the last changes to your scratches on this device.",
        ),
      ),
  });
  const lensesChanged = new EventEmitter<void>();
  const from = origins();
  const panel = resultPanel(
    { current, away },
    () => lensesChanged.fire(),
    (doc) => checks.later(doc),
  );
  const checks = scratchChecks(current, (doc) =>
    Object.keys(panel.samples(doc.uri.authority)),
  );
  const files = scratchFiles(store, (theirs) => void tellTheirs(theirs));

  async function startOver() {
    const sure = t("Start Over");
    const picked = await window.showWarningMessage(
      t("Start over without the scratches kept on this device?"),
      {
        modal: true,
        detail: t("They cannot be brought back after this."),
      },
      sure,
    );
    if (picked === sure) await store.startOver();
  }

  // Whatever goes wrong, somebody hears about it.
  async function guarded(work: () => Promise<unknown>) {
    try {
      await work();
    } catch (error) {
      if (!(error instanceof Unreadable))
        return void window.showErrorMessage(
          t("Spook could not open your scratches. Try again."),
        );
      const reload = t("Reload Window");
      const over = t("Start Over…");
      const picked = await window.showErrorMessage(error.message, reload, over);
      if (picked === reload)
        await commands.executeCommand("workbench.action.reloadWindow");
      if (picked === over) await guarded(startOver);
    }
  }

  async function tellTheirs(theirs: Scratch) {
    const open = t("Open It");
    const picked = await window.showWarningMessage(
      t(
        "This scratch also changed in another window. That text is kept as a scratch of its own.",
      ),
      open,
    );
    if (picked === open) await guarded(() => show(theirs));
  }

  async function take(origin: Origin) {
    const { kind } = origin;
    const remote = current();
    if (!kind || !remote) return;
    const doc = await workspace.openTextDocument(origin.uri);
    const sample = await pick(
      remote,
      doc,
      origin.place.start,
      kind,
      () => current() === remote && !doc.isClosed,
    );
    if (!sample || current() !== remote) return;
    if (!sample.inputs?.size) {
      void window.showInformationMessage(
        t("This run has no shareable inputs. Enter your own values."),
      );
      return;
    }
    return {
      samples: recordedSamples(sample),
      note:
        t("From the run of {0}.", runTimestamp(sample.clock, sample.run)) +
        " " +
        (kind === "automation"
          ? t(
              "Only trigger index, platform and entity ID are included where available.",
            )
          : t(
              "Only declared numeric and boolean fields are included where available.",
            )),
    };
  }

  function subjectOf(doc: TextDocument): Subject {
    const id = doc.uri.authority;
    const origin = from.get(id);
    return {
      id,
      doc,
      label: (doc.uri.path.split("/").at(-1) ?? "").replace(/\.jinja$/, ""),
      ...(origin?.kind && {
        take: () => takingItsTime(take(origin)).catch(takeFailed),
      }),
    };
  }

  function takeFailed() {
    void window.showWarningMessage(
      t("Could not load template inputs. Check the connection and try again."),
    );
    return undefined;
  }

  // Show a scratch with its result beside it, in the tab it already has.
  async function show(scratch: Scratch) {
    const [tab] = scratchTabs(scratch.id);
    const origin = from.get(scratch.id);
    const editor = await window.showTextDocument(
      tab?.input.uri ?? scratchUri(scratch, origin?.name),
      {
        viewColumn: tab?.group.viewColumn ?? ViewColumn.Active,
        preview: false,
      },
    );
    await store.opened(scratch.id);
    panel.show(subjectOf(editor.document));
    panel.reveal();
  }

  const isOpen = (id: string) => scratchTabs(id).length > 0;

  async function open() {
    const active = window.activeTextEditor?.document;
    if (active && isScratch(active.uri)) {
      panel.show(subjectOf(active));
      panel.reveal();
      return;
    }
    const last = (await store.last()) ?? (await store.list())[0];
    await show(last ?? (await store.add({ text: example(), untouched: true })));
  }

  const openNew = async () => show(await store.add({ text: "" }, isOpen));

  // The text of Home Assistant's template tool. It never goes over a scratch
  // that is there. Handed over again as it was, it is the one from before.
  async function openText(text: string) {
    const template = text.replaceAll("\r\n", "\n");
    if (!template.trim()) return open();
    const same = (await store.list()).find((one) => one.text === template);
    await show(same ?? (await store.add({ text: template }, isOpen)));
  }

  async function tryIt(guard: unknown) {
    const origin = await templateToTry(resolve, guard);
    if (!origin) return;
    // Go on with the one that is already about this template.
    const known = from.find(origin.uri, origin.place);
    const scratch =
      (known === undefined ? undefined : await store.read(known)) ??
      (await store.add(
        {
          text: origin.place.value.replaceAll("\r\n", "\n"),
          untouched: true,
        },
        isOpen,
      ));
    from.set(scratch.id, origin);
    await show(scratch);
    lensesChanged.fire();
  }

  // The tab shows the name, so another name is another address. The text, the
  // place in it and the result stay.
  async function retitle(scratch: Scratch) {
    for (const tab of scratchTabs(scratch.id)) {
      const uri = scratchUri(scratch);
      const old = tab.input.uri.toString();
      if (old === uri.toString()) continue;
      const doc = workspace.textDocuments.find(
        (one) => one.uri.toString() === old,
      );
      if (doc?.isDirty && !(await doc.save())) return;
      const editor = window.visibleTextEditors.find(
        ({ document }) => document === doc,
      );
      await window.showTextDocument(uri, {
        viewColumn: tab.group.viewColumn,
        preview: false,
        selection: editor?.selection,
      });
      await window.tabGroups.close(
        scratchTabs(scratch.id).filter(
          ({ input }) => input.uri.toString() === old,
        ),
        true,
      );
    }
  }

  async function name(scratch: Scratch) {
    const others = (await store.list()).filter(({ id }) => id !== scratch.id);
    const typed = await window.showInputBox({
      title: scratch.name ? t("Rename Scratch") : t("Keep with a Name"),
      value: scratch.name,
      prompt: t("Only the text and this name are kept, on this device."),
      placeHolder: t("Lights that are on"),
      validateInput: (value) => nameProblem(value, others),
    });
    const next = typed?.trim();
    if (!next || next === scratch.name) return;
    // Another window may have used the name while this one asked.
    if (!(await store.rename(scratch.id, next))) {
      void window.showWarningMessage(
        t("There is already a scratch with this name."),
      );
      return;
    }
    await retitle({ ...scratch, name: next });
    lensesChanged.fire();
  }

  async function nameActive() {
    const doc = window.activeTextEditor?.document;
    if (!doc || !isScratch(doc.uri)) return;
    const scratch = await store.read(doc.uri.authority);
    if (scratch) await name(scratch);
  }

  async function remove(scratch: Scratch) {
    // Save first what was typed last, so Undo brings that back too.
    for (const doc of workspace.textDocuments)
      if (doc.uri.authority === scratch.id && isScratch(doc.uri) && doc.isDirty)
        await doc.save();
    const removed = await store.remove(scratch.id);
    if (!removed) return;
    await window.tabGroups.close(scratchTabs(scratch.id), true);

    const undo = t("Undo");
    void window
      .showInformationMessage(t("Deleted “{0}”.", titleOf(removed)), undo)
      .then((picked) => {
        if (picked === undo) return guarded(() => store.putBack(removed));
      });
  }

  async function list() {
    const rename: QuickInputButton = {
      iconPath: new ThemeIcon("edit"),
      tooltip: t("Rename"),
    };
    const trash: QuickInputButton = {
      iconPath: new ThemeIcon("trash"),
      tooltip: t("Delete"),
    };
    const add: QuickInputButton = {
      iconPath: new ThemeIcon("add"),
      tooltip: t("New Scratch"),
    };
    const rowsOf = (scratches: Scratch[]): Row[] =>
      scratches.map((scratch) => ({
        label: titleOf(scratch),
        description: agoText(scratch.at),
        detail: scratch.name === undefined ? t("No name yet") : undefined,
        buttons: [rename, trash],
        scratch,
      }));
    const fresh: QuickPickItem = {
      label: "$(add) " + t("New Scratch"),
      alwaysShow: true,
    };

    const picker = window.createQuickPick<Row | QuickPickItem>();
    picker.title = t("Template Scratches");
    picker.placeholder = t("Open a scratch, or start a new one");
    picker.buttons = [add];
    picker.busy = true;
    const refresh = async () => {
      picker.items = [...rowsOf(await store.list()), fresh];
    };
    const over = (work: () => Promise<unknown>) => {
      picker.hide();
      void guarded(work);
    };
    picker.onDidTriggerButton((button) => {
      if (button !== QuickInputButtons.Back) over(openNew);
    });
    picker.onDidTriggerItemButton(({ item, button }) => {
      if (!("scratch" in item)) return;
      if (button === rename) return over(() => name(item.scratch));
      void guarded(async () => {
        await remove(item.scratch);
        await refresh();
      });
    });
    picker.onDidAccept(() => {
      const [item] = picker.selectedItems;
      if (!item) return;
      over("scratch" in item ? () => show(item.scratch) : openNew);
    });
    picker.onDidHide(() => picker.dispose());
    picker.show();
    try {
      await refresh();
      picker.busy = false;
    } catch (error) {
      picker.hide();
      throw error;
    }
  }

  async function putBack() {
    const doc = window.activeTextEditor?.document;
    if (!doc || !isScratch(doc.uri)) return;
    await from.putBack(doc.uri.authority, doc);
  }

  async function lenses(doc: TextDocument) {
    const top = new Range(0, 0, 0, 0);
    const lens = (title: string, command: string) =>
      new CodeLens(top, { title, command });
    const id = doc.uri.authority;
    const origin = from.get(id);
    const scratch = await store.read(id).catch(() => undefined);
    return [
      ...(origin
        ? [
            lens(
              "$(reply) " + t("Put It Back in {0}", origin.name),
              "spook.putItBack",
            ),
          ]
        : []),
      ...(panel.open
        ? []
        : [
            lens("$(open-preview) " + t("Show Result"), "spook.openScratchpad"),
          ]),
      ...(scratch && scratch.name === undefined
        ? [lens("$(bookmark) " + t("Keep with a Name…"), "spook.nameScratch")]
        : []),
      lens("$(list-unordered) " + t("Scratches…"), "spook.scratches"),
    ];
  }

  // What the editor knows about a scratch, like it does for a file with macros.
  function sourceOf(doc: TextDocument) {
    return { samples: panel.samples(doc.uri.authority) };
  }

  const selector = { scheme: scratchScheme };
  const command = (id: string, work: (guard?: unknown) => Promise<unknown>) =>
    commands.registerCommand("spook." + id, (guard?: unknown) =>
      guarded(() => work(guard)),
    );
  const registered = Disposable.from(
    files,
    checks.disposable,
    lensesChanged,
    from,
    panel,
    command("openScratchpad", open),
    command("scratches", list),
    command("nameScratch", nameActive),
    command("tryInScratchpad", tryIt),
    command("putItBack", putBack),
    languages.registerCodeLensProvider(selector, {
      onDidChangeCodeLenses: lensesChanged.event,
      provideCodeLenses: lenses,
    }),
    window.onDidChangeActiveTextEditor((editor) => {
      if (!editor || !isScratch(editor.document.uri)) return;
      panel.follow(subjectOf(editor.document));
      void store.opened(editor.document.uri.authority).catch(() => undefined);
    }),
    window.tabGroups.onDidChangeTabs(({ closed }) => {
      const ids = closed.flatMap(({ input }) => {
        const uri = (input as { uri?: Uri } | undefined)?.uri;
        return uri && isScratch(uri) ? [uri.authority] : [];
      });
      for (const id of new Set(ids)) {
        if (isOpen(id)) continue;
        panel.closed(id);
        from.forget(id);
      }
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (contentChanges.length) panel.edited(document);
    }),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.live.feedback")) panel.settings();
    }),
    workspace.onDidGrantWorkspaceTrust(() => {
      panel.connect();
      checks.refresh();
    }),
  );
  context.subscriptions.push(registered);

  return {
    sourceOf,
    openText: (text: string) => guarded(() => openText(text)),
    hover: (resolveTemplate: ResolveSource) =>
      languages.registerHoverProvider(selector, {
        async provideHover(doc, position, token) {
          const source = await resolveTemplate(doc, doc.offsetAt(position));
          if (!source || token.isCancellationRequested) return;
          const found = await templateHover(source, doc.offsetAt(position));
          if (!found || token.isCancellationRequested) return;
          return new Hover(
            hoverContents(found.card, undefined, source.data),
            new Range(doc.positionAt(found.start), doc.positionAt(found.end)),
          );
        },
      }),
    changeHome() {
      panel.connect();
      checks.refresh();
    },
    // Signing out, another account or another home. The scratches stay: they
    // are somebody's own. What came from the home goes.
    goodbye() {
      from.clear();
      checks.clear();
      panel.goodbye();
      lensesChanged.fire();
    },
  };
}
