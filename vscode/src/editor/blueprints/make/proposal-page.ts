import {
  type Uri,
  type WebviewPanel,
  window,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import { homeName } from "../../../connection/home-name.ts";
import { t } from "../../../i18n.ts";
import { ghostFolder } from "../../../pages/ghost.ts";
import { messageOf } from "../../../protocol/values.ts";
import { reportError } from "../../workspace/document-commands.ts";
import { rangeOf } from "../../yaml/ranges.ts";
import type { NewBlueprint } from "./blueprint.ts";
import { isInFolder, localFolder, writeInFolder } from "./local.ts";
import { type MakeAction, type MakePage, makePage } from "./page.ts";
import { saveAtHome, saveNew, whyNotSaved } from "./save.ts";
import type { Source } from "./source.ts";
import { changed, type MakeHost, type Subject } from "./subject.ts";
import { useEdit } from "./use.ts";
import { folderOf } from "./words.ts";

// A blueprint that is made, and not saved anywhere yet.
type Proposal = {
  subject: Subject;
  source: Source;
  made: NewBlueprint;
  name: string;
  hasSecrets: boolean;
};

// The page that shows the blueprint, and saves it when asked to.
export class ProposalPage {
  private readonly proposal: Proposal;
  private readonly host: MakeHost;
  private readonly sameVisit: () => boolean;
  private readonly panel: WebviewPanel;
  private closed = false;
  private busy = false;

  // Where the blueprint is, once it is saved. The path is the one Home
  // Assistant knows it by, the file is from the configuration folder.
  private saved?: { path: string; file: string };
  // The one on this computer, when there is one.
  private local?: Uri;

  constructor(
    proposal: Proposal,
    host: MakeHost,
    page: MakePage,
    onClosed: (closed: ProposalPage) => void,
  ) {
    this.proposal = proposal;
    this.host = host;
    this.sameVisit = host.sameVisit();
    this.panel = window.createWebviewPanel(
      "spook.makeBlueprint",
      t("New Blueprint"),
      window.activeTextEditor?.viewColumn ?? 1,
      {
        enableScripts: true,
        localResourceRoots: ghostFolder(),
        enableCommandUris: false,
      },
    );
    this.panel.onDidDispose(() => {
      this.closed = true;
      onClosed(this);
    });
    this.panel.webview.onDidReceiveMessage((action: unknown) =>
      this.act(action),
    );
    this.draw(page);
  }

  close() {
    if (!this.closed) this.panel.dispose();
  }

  // What is on the page belongs to the home the person was at.
  refresh() {
    if (!this.sameVisit()) this.close();
  }

  private draw(page: MakePage) {
    const home = this.host.current() ?? this.host.away();
    this.panel.webview.html = makePage(
      home ? homeName(home) : "",
      page,
      this.panel.webview,
    );
  }

  private async act(action: unknown) {
    if (this.closed || this.busy) return;
    const actions: Record<MakeAction, () => unknown> = {
      save: () => this.save(),
      document: () => this.openDocument(),
      cancel: () => this.close(),
      use: () => this.use(),
      open: () => this.openSaved(),
    };
    if (typeof action !== "string" || !Object.hasOwn(actions, action)) return;

    this.busy = true;
    try {
      await actions[action as MakeAction]();
    } catch (error) {
      await reportError(error);
    } finally {
      this.busy = false;
    }
  }

  private async save() {
    const { current, linked, studioFolder } = this.host;
    const { subject, made, name, hasSecrets } = this.proposal;
    const { kind, valid, home, data, doc } = subject;
    const remote = current();
    const studio = studioFolder();
    const why = whyNotSaved(remote, home, studio);
    if (!remote || why) throw new Error(why);

    const check = () => {
      if (!valid()) throw changed();
      if (current() !== remote || this.closed)
        throw new Error(t("The connection changed. Nothing is saved."));
    };
    check();
    if (hasSecrets) {
      if (!(await saveWithSecrets())) return;
      check();
    }

    const folder = studio ?? localFolder(doc, linked);
    const path = await saveNew(kind, name, check, async (file) => {
      if (folder && (await isInFolder(folder, file))) return false;
      check();
      if (!studio) return saveAtHome(remote, file, made.text, check);
      this.local = await writeInFolder(studio, file, made.text);
      return true;
    });
    if (!path) return;

    // From here on it is saved, also when the rest does not work.
    const file = `${folderOf(kind)}/${path}`;
    this.saved = { path, file };
    // This only decides on a note. The blueprint is saved, whatever it says.
    const known = await data?.blueprints(kind, 0).catch(() => undefined);
    if (this.closed) return;

    const notes: string[] = [];
    if (folder && !studio) notes.push(await this.saveLocal(folder, file));
    if (this.closed) return;
    if (!known)
      notes.push(
        t("Spook could not check whether your home lists it already."),
      );
    else if (!known.some((one) => one.path === path))
      notes.push(
        t(
          "Your home does not list it yet. Reload your automations and scripts in Home Assistant, and it does.",
        ),
      );
    this.draw({
      state: "saved",
      name,
      file,
      notes,
      canOpen: !!(this.local ?? this.host.fileOf(file)),
      ...(valid() && { use: useOffer(subject) }),
    });
  }

  // The home has it already, so this never fails the save.
  private async saveLocal(folder: WorkspaceFolder, file: string) {
    try {
      this.local = await writeInFolder(folder, file, this.proposal.made.text);
      return t("It is in your folder {0} in VS Code too.", folder.name);
    } catch (error) {
      return t(
        "Your home has it, but Spook could not put it in your folder {0}: {1}",
        folder.name,
        messageOf(error, String(error)),
      );
    }
  }

  private async openDocument() {
    const doc = await workspace.openTextDocument({
      language: "yaml",
      content: this.proposal.made.text,
    });
    await window.showTextDocument(doc, { preview: false });
  }

  private async openSaved() {
    const uri = this.local ?? (this.saved && this.host.fileOf(this.saved.file));
    if (!uri) throw new Error(t("The connection changed. Try again."));
    await window.showTextDocument(uri, { preview: false });
  }

  private async use() {
    const { subject, source, made } = this.proposal;
    const { doc, valid, written, start } = subject;
    if (!this.saved) return;
    if (!valid()) throw changed();
    const edit = useEdit(written, source, this.saved.path, made);
    if (!edit) throw changed();

    const editor = await window.showTextDocument(doc, { preview: false });
    if (!valid()) throw changed();
    const range = rangeOf(doc, edit, start);
    if (!(await editor.edit((change) => change.replace(range, edit.text))))
      throw new Error(t("VS Code could not change the text."));
    this.close();
  }
}

async function saveWithSecrets() {
  const anyway = t("Save Anyway");
  const choice = await window.showWarningMessage(
    t("Save it with what looks like a password or a token?"),
    {
      modal: true,
      detail: t(
        "It is in the blueprint as text. Everybody you give the blueprint to can read it.",
      ),
    },
    anyway,
  );
  return choice === anyway;
}

// Letting the automation or script become a use of its own blueprint.
function useOffer({ kind, inFile }: Subject) {
  return {
    label:
      kind === "script"
        ? t("Let This Script Use It")
        : t("Let This Automation Use It"),
    about: inFile
      ? t(
          "What you made it from can use the blueprint too, with the values it has now. That changes the file here, and you save it yourself.",
        )
      : t(
          "What you made it from can use the blueprint too, with the values it has now. That changes the draft, and your home gets it when you save.",
        ),
  };
}
