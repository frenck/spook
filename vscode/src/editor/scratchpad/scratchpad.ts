import {
  CodeLens,
  commands,
  type Disposable,
  EventEmitter,
  type ExtensionContext,
  Range,
  type TextDocument,
  ViewColumn,
  window,
  workspace,
} from "vscode";

import { t } from "../../i18n.ts";
import type { ResolveSource } from "../completion/source.ts";
import { isScratch } from "./address.ts";
import { scratchChecks } from "./checks.ts";
import { example } from "./example.ts";
import { scratchFiles, scratchTabs, scratchUri } from "./files.ts";
import { origins } from "./origin.ts";
import { ResultPanel } from "./panel.ts";
import { pickScratch, titleOf } from "./scratch-picker.ts";
import type { Home, Subject } from "./scratch-view.ts";
import {
  nameProblem,
  type Scratch,
  scratchStore,
  UnreadableStore,
} from "./store.ts";
import { type PickRun, takeSamples } from "./take-samples.ts";
import { templateToTry } from "./try.ts";

export type Host = Home & { resolve: ResolveSource; pick: PickRun };

const isOpen = (id: string) => scratchTabs(id).length > 0;

// The scratch in front of the person typing.
function activeScratch() {
  const doc = window.activeTextEditor?.document;
  return doc && isScratch(doc.uri) ? doc : undefined;
}

// Templates to try out, each in a tab of its own with its result beside it.
export class Scratchpad implements Disposable {
  private readonly host: Host;
  private readonly store: ReturnType<typeof scratchStore>;
  private readonly files: Disposable;
  private readonly origins = origins();
  readonly panel: ResultPanel;
  readonly checks: ReturnType<typeof scratchChecks>;
  readonly lensesChanged = new EventEmitter<void>();

  constructor(
    { secrets, globalState }: Pick<ExtensionContext, "secrets" | "globalState">,
    host: Host,
  ) {
    this.host = host;
    this.store = scratchStore(secrets, globalState, {
      onLost: () =>
        void window.showWarningMessage(
          t(
            "VS Code did not keep the last changes to your scratches on this device.",
          ),
        ),
    });
    this.panel = new ResultPanel(host, {
      onVisible: () => this.lensesChanged.fire(),
      onNames: (doc) => this.checks.later(doc),
    });
    this.checks = scratchChecks(host.current, (doc) =>
      Object.keys(this.panel.samples(doc.uri.authority)),
    );
    this.files = scratchFiles(
      this.store,
      (theirs) => void this.tellTheirs(theirs),
    );
  }

  dispose() {
    this.files.dispose();
    this.checks.disposable.dispose();
    this.lensesChanged.dispose();
    this.origins.dispose();
    this.panel.dispose();
  }

  // Runs something a person asked for, and says so when it goes wrong.
  async guarded(work: () => Promise<unknown>) {
    try {
      await work();
    } catch (error) {
      if (!(error instanceof UnreadableStore))
        return void window.showErrorMessage(
          t("Spook could not open your scratches. Try again."),
        );
      const reload = t("Reload Window");
      const over = t("Start Over…");
      const picked = await window.showErrorMessage(error.message, reload, over);
      if (picked === reload)
        await commands.executeCommand("workbench.action.reloadWindow");
      if (picked === over) await this.guarded(() => this.startOver());
    }
  }

  private async startOver() {
    const sure = t("Start Over");
    const picked = await window.showWarningMessage(
      t("Start over without the scratches kept on this device?"),
      {
        modal: true,
        detail: t("They cannot be brought back after this."),
      },
      sure,
    );
    if (picked === sure) await this.store.startOver();
  }

  private async tellTheirs(theirs: Scratch) {
    const open = t("Open It");
    const picked = await window.showWarningMessage(
      t(
        "This scratch also changed in another window. That text is kept as a scratch of its own.",
      ),
      open,
    );
    if (picked === open) await this.guarded(() => this.show(theirs));
  }

  private subjectOf(doc: TextDocument): Subject {
    const id = doc.uri.authority;
    const origin = this.origins.get(id);
    return {
      id,
      doc,
      label: (doc.uri.path.split("/").at(-1) ?? "").replace(/\.jinja$/, ""),
      ...(origin?.kind && { take: () => takeSamples(origin, this.host) }),
    };
  }

  private showResult(doc: TextDocument) {
    this.panel.show(this.subjectOf(doc));
    this.panel.reveal();
  }

  // Show a scratch with its result beside it, in the tab it already has.
  private async show(scratch: Scratch) {
    const [tab] = scratchTabs(scratch.id);
    const origin = this.origins.get(scratch.id);
    const editor = await window.showTextDocument(
      tab?.input.uri ?? scratchUri(scratch, origin?.name),
      {
        viewColumn: tab?.group.viewColumn ?? ViewColumn.Active,
        preview: false,
      },
    );
    await this.store.opened(scratch.id);
    this.showResult(editor.document);
  }

  async open() {
    const active = activeScratch();
    if (active) return this.showResult(active);

    const last = (await this.store.last()) ?? (await this.store.list())[0];
    await this.show(
      last ?? (await this.store.add({ text: example(), untouched: true })),
    );
  }

  private async openNew() {
    await this.show(await this.store.add({ text: "" }, isOpen));
  }

  // The text of Home Assistant's template tool. It never goes over a scratch
  // that is there. Handed over again as it was, it is the one from before.
  async openText(text: string) {
    const template = text.replaceAll("\r\n", "\n");
    if (!template.trim()) return this.open();
    const same = (await this.store.list()).find((one) => one.text === template);
    await this.show(same ?? (await this.store.add({ text: template }, isOpen)));
  }

  // The template under the cursor, in a scratch of its own.
  async tryTemplate(guard: unknown) {
    const origin = await templateToTry(this.host.resolve, guard);
    if (!origin) return;
    // Go on with the one that is already about this template.
    const known = this.origins.find(origin.uri, origin.place);
    const scratch =
      (known === undefined ? undefined : await this.store.read(known)) ??
      (await this.store.add(
        {
          text: origin.place.value.replaceAll("\r\n", "\n"),
          untouched: true,
        },
        isOpen,
      ));
    this.origins.set(scratch.id, origin);
    await this.show(scratch);
    this.lensesChanged.fire();
  }

  // The tab shows the name, so another name is another address. The text, the
  // place in it and the result stay.
  private async retitle(scratch: Scratch) {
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

  private async name(scratch: Scratch) {
    const others = (await this.store.list()).filter(
      ({ id }) => id !== scratch.id,
    );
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
    if (!(await this.store.rename(scratch.id, next))) {
      void window.showWarningMessage(
        t("There is already a scratch with this name."),
      );
      return;
    }
    await this.retitle({ ...scratch, name: next });
    this.lensesChanged.fire();
  }

  async nameActive() {
    const doc = activeScratch();
    const scratch = doc && (await this.store.read(doc.uri.authority));
    if (scratch) await this.name(scratch);
  }

  private async remove(scratch: Scratch) {
    // Save first what was typed last, so Undo brings that back too.
    for (const doc of workspace.textDocuments)
      if (doc.uri.authority === scratch.id && isScratch(doc.uri) && doc.isDirty)
        await doc.save();
    const removed = await this.store.remove(scratch.id);
    if (!removed) return;
    await window.tabGroups.close(scratchTabs(scratch.id), true);

    const undo = t("Undo");
    void window
      .showInformationMessage(t("Deleted “{0}”.", titleOf(removed)), undo)
      .then((picked) => {
        if (picked === undo)
          return this.guarded(() => this.store.putBack(removed));
      });
  }

  choose() {
    return pickScratch({
      list: () => this.store.list(),
      show: (scratch) => this.show(scratch),
      openNew: () => this.openNew(),
      name: (scratch) => this.name(scratch),
      remove: (scratch) => this.remove(scratch),
      guarded: (work) => this.guarded(work),
    });
  }

  async putBack() {
    const doc = activeScratch();
    if (doc) await this.origins.putBack(doc.uri.authority, doc);
  }

  async lenses(doc: TextDocument) {
    const id = doc.uri.authority;
    const origin = this.origins.get(id);
    // Without the storage the other lenses still work.
    const scratch = await this.store.read(id).catch(() => undefined);

    const top = new Range(0, 0, 0, 0);
    const lenses: CodeLens[] = [];
    const add = (title: string, command: string) =>
      lenses.push(new CodeLens(top, { title, command }));
    if (origin)
      add(
        "$(reply) " + t("Put It Back in {0}", origin.name),
        "spook.putItBack",
      );
    if (!this.panel.open)
      add("$(open-preview) " + t("Show Result"), "spook.openScratchpad");
    if (scratch && scratch.name === undefined)
      add("$(bookmark) " + t("Keep with a Name…"), "spook.nameScratch");
    add("$(list-unordered) " + t("Scratches…"), "spook.scratches");
    return lenses;
  }

  // Another editor is active now.
  follow(doc: TextDocument) {
    if (!isScratch(doc.uri)) return;
    this.panel.follow(this.subjectOf(doc));
    // Only decides which scratch opens first next time.
    void this.store.opened(doc.uri.authority).catch(() => undefined);
  }

  // The last tab of a scratch takes what was only in memory along.
  closed(ids: Iterable<string>) {
    for (const id of ids) {
      if (isOpen(id)) continue;
      this.panel.closed(id);
      this.origins.forget(id);
    }
  }

  // Signing out, another account or another home. The scratches stay, because
  // they were written here. What came from the home goes.
  goodbye() {
    this.origins.clear();
    this.checks.clear();
    this.panel.goodbye();
    this.lensesChanged.fire();
  }
}
