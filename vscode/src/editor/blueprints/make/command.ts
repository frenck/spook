import {
  commands,
  type ExtensionContext,
  Range,
  type TextDocument,
  type TextEditor,
  type Uri,
  type WebviewPanel,
  window,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import type { Away } from "../../../connection/away.ts";
import { homeName } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { ghostFolder } from "../../../pages/ghost.ts";
import { mapping } from "../../../protocol/values.ts";
import type { ResolveSource } from "../../completion/source.ts";
import { checkSectionEdit } from "../../configuration/sections.ts";
import type { Draft } from "../../drafts/draft.ts";
import type { HomeData } from "../../home/home-data.ts";
import { reportError } from "../../workspace/document-commands.ts";
import type { BlueprintKind } from "../catalog.ts";
import { type Made, makeBlueprint } from "./blueprint.ts";
import { canBeInput, type Candidate, candidatesIn } from "./candidates.ts";
import { detailsOf } from "./details.ts";
import { fixedIn } from "./fixed.ts";
import { suggestedInputs, takenNames } from "./inputs.ts";
import { isInFolder, localFolder, writeInFolder } from "./local.ts";
import {
  type MakeAction,
  type MakePage,
  makePage,
  type Remark,
} from "./page.ts";
import { doesOther, doesTheSame, filledIn, useOf } from "./proof.ts";
import { askInputs, askNames } from "./questions.ts";
import { saveAtHome, saveNew, suggestedPath, whyNotSaved } from "./save.ts";
import { outdented, type Source, sourceOf } from "./source.ts";
import { useEdit } from "./use.ts";
import { fixedText, folderOf, leftText, linesText } from "./words.ts";

type Host = {
  current: () => Remote | undefined;
  away: () => Away | undefined;
  lookup: (uri: Uri) => Draft | undefined;
  resolve: ResolveSource;
  // Gives a check that fails once somebody signs out or chooses another home.
  sameVisit: () => () => boolean;
  // Where a file of the connected home is in VS Code.
  fileOf: (path: string) => Uri | undefined;
  // Whether a folder in VS Code is linked to the connected home.
  linked: (folder: WorkspaceFolder) => boolean;
  // The configuration folder of the home itself, in Studio Code Server.
  studioFolder: () => WorkspaceFolder | undefined;
};

// The automation or script in the editor, for as long as nothing changes it.
type Subject = {
  doc: TextDocument;
  kind: BlueprintKind;
  written: string;
  start: number;
  // The home it belongs to, as far as Spook knows.
  home?: string;
  data?: HomeData;
  inFile: boolean;
  valid: () => boolean;
};

type Work = {
  subject: Subject;
  source: Source;
  made: Made;
  name: string;
  hasSecrets: boolean;
  visit: () => boolean;
  panel: WebviewPanel;
  // Where the blueprint is, once it is saved.
  path?: string;
  file?: string;
  // The one on this computer, when there is one.
  local?: Uri;
  busy: boolean;
};

const changed = () =>
  new Error(
    t(
      "This changed since you started, so nothing is written over it. Make the blueprint again.",
    ),
  );

// Turns an automation or script of somebody's own into a blueprint.
export function registerMakeBlueprint(
  context: ExtensionContext,
  {
    current,
    away,
    lookup,
    resolve,
    sameVisit,
    fileOf,
    linked,
    studioFolder,
  }: Host,
) {
  let work: Work | undefined;

  async function subjectOf(editor: TextEditor): Promise<Subject> {
    const doc = editor.document;
    const draft = lookup(doc.uri);
    const { version } = doc;
    const revision = draft?.revision;
    const visit = sameVisit();
    const offset = doc.offsetAt(editor.selection.active);
    const found = await resolve(doc, offset);
    const { kind } = found ?? {};
    if (!found || (kind !== "automation" && kind !== "script"))
      throw new Error(t("Put the cursor in an automation or a script first."));
    if (!draft) checkSectionEdit(doc, found);

    // Losing the connection for a moment changes nothing in what is here.
    const valid = () =>
      workspace.isTrusted &&
      !doc.isClosed &&
      doc.version === version &&
      lookup(doc.uri) === draft &&
      draft?.revision === revision &&
      !draft?.busy &&
      visit();
    return {
      doc,
      kind,
      written: found.text,
      start: found.start,
      home: draft?.home ?? (found.data && current()?.home),
      data: found.data,
      inFile: !draft,
      valid,
    };
  }

  // Home Assistant has the last word about what a blueprint does. It cannot say
  // so without a connection, and then the way Spook fills it in has to do.
  async function prove(
    { home, valid }: Subject,
    source: Source,
    made: Made,
    name: string,
  ) {
    const filled = filledIn(source, made);
    if (!filled || !doesTheSame(source, made, filled))
      throw new Error(doesOther());

    const here = t(
      "Spook filled this in with the values of now, and it does the same as what you have. Home Assistant did not look at it.",
    );
    const remote = current();
    if (
      !remote ||
      remote.home !== home ||
      !remote.client.result.capabilities.includes("editor.fill_in_blueprint")
    )
      return here;

    let answer: Record<string, unknown>;
    try {
      answer = await remote.client.request<Record<string, unknown>>(
        "spook/editor/fill_in_blueprint",
        {
          kind: source.kind,
          config: useOf(source, suggestedPath(name), made),
          blueprint: made.text,
        },
      );
    } catch (error) {
      if (current() !== remote && valid()) return here;
      throw error;
    }
    if (typeof answer.problem === "string")
      throw new Error(
        t(
          "Home Assistant cannot use this blueprint, so Spook does not save it: {0}",
          answer.problem,
        ),
      );
    if (!mapping(answer.config) || !doesTheSame(source, made, answer.config))
      throw new Error(doesOther());
    return t(
      "Home Assistant filled this in with the values of now, and it does the same as what you have.",
    );
  }

  async function start(editor: TextEditor) {
    const subject = await subjectOf(editor);
    const { kind, valid } = subject;
    const written = subject.inFile
      ? outdented(subject.written)
      : subject.written;
    const source = sourceOf(kind, written, subject.inFile);
    if ("problem" in source) throw new Error(source.problem);

    const details = await detailsOf(subject.data);
    const candidates = candidatesIn(source, details);
    const possible = candidates.filter(canBeInput);
    if (!possible.length)
      throw new Error(
        t(
          "There is nothing in here that can become an input, so a blueprint of it would be the same for everybody.",
        ),
      );
    if (!valid()) throw changed();

    // A blueprint cannot have a secret in it, so that is no choice.
    const always = possible.filter(isSecretName);
    const choice = possible.filter((one) => !isSecretName(one));
    const ticked = choice.length
      ? await askInputs(source, choice, details)
      : [];
    if (!ticked) return;
    const chosen = possible.filter(
      (one) => always.includes(one) || ticked.includes(one),
    );

    const taken = takenNames(source);
    const inputs = await askNames(
      suggestedInputs(chosen, taken, details),
      taken,
      details,
    );
    if (!inputs) return;
    if (!valid()) throw changed();

    const { alias, description } = source.config;
    const name =
      typeof alias === "string" && alias.trim()
        ? alias.trim()
        : kind === "script"
          ? t("My script")
          : t("My automation");
    const about = typeof description === "string" ? description.trim() : "";
    const made = makeBlueprint(
      source,
      { name, ...(about && { description: about }) },
      inputs,
      details,
    );
    if (!made) throw new Error(doesOther());
    const checked = await prove(subject, source, made, name);
    if (!valid()) throw changed();

    const fixed = fixedIn(source, candidates, inputs);
    const remarks = (secret: boolean) =>
      fixed
        .filter(({ kind }) => (kind === "secret") === secret)
        .map((one) =>
          remark(one.places.map(made.lineOf), fixedText(one, details)),
        );
    const secrets = remarks(true);
    const why = whyNotSaved(current(), subject.home, studioFolder());
    show(
      { subject, source, made, name, hasSecrets: !!secrets.length },
      {
        state: "ready",
        name,
        text: made.text,
        checked,
        secrets,
        left: leftRemarks(made),
        fixed: remarks(false),
        ...(why && {
          notSaved: [
            why,
            t(
              "Open it as a document and save that yourself, in {0} in the configuration folder of your home.",
              folderOf(kind),
            ),
          ],
        }),
      },
    );
  }

  function show(
    made: Pick<Work, "subject" | "source" | "made" | "name" | "hasSecrets">,
    page: MakePage,
  ) {
    work?.panel.dispose();
    const panel = window.createWebviewPanel(
      "spook.makeBlueprint",
      t("New Blueprint"),
      window.activeTextEditor?.viewColumn ?? 1,
      {
        enableScripts: true,
        localResourceRoots: ghostFolder(),
        enableCommandUris: false,
      },
    );
    const own: Work = { ...made, visit: sameVisit(), panel, busy: false };
    work = own;
    panel.onDidDispose(() => {
      if (work === own) work = undefined;
    });
    panel.webview.onDidReceiveMessage((action: unknown) => act(own, action));
    draw(own, page);
  }

  function draw({ panel }: Work, page: MakePage) {
    const home = current() ?? away();
    panel.webview.html = makePage(
      home ? homeName(home) : "",
      page,
      panel.webview,
    );
  }

  async function act(own: Work, action: unknown) {
    if (own !== work || own.busy) return;
    const actions: Record<MakeAction, () => unknown> = {
      save: () => save(own),
      document: () => openDocument(own),
      cancel: () => own.panel.dispose(),
      use: () => use(own),
      open: () => openSaved(own),
    };
    if (typeof action !== "string" || !Object.hasOwn(actions, action)) return;
    own.busy = true;
    try {
      await actions[action as MakeAction]();
    } catch (error) {
      await reportError(error);
    } finally {
      own.busy = false;
    }
  }

  async function save(own: Work) {
    const { subject, made, name, hasSecrets } = own;
    const { kind, valid, home, data, doc } = subject;
    const remote = current();
    const studio = studioFolder();
    const why = whyNotSaved(remote, home, studio);
    if (!remote || why) throw new Error(why);
    function check() {
      if (!valid()) throw changed();
      if (current() !== remote || own !== work)
        throw new Error(t("The connection changed. Nothing is saved."));
    }
    check();

    if (hasSecrets) {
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
      if (choice !== anyway) return;
      check();
    }
    const folder = studio ?? localFolder(doc, linked);
    const path = await saveNew(kind, name, check, async (file) => {
      if (folder && (await isInFolder(folder, file))) return false;
      check();
      if (!studio) return saveAtHome(remote, file, made.text, check);
      own.local = await writeInFolder(studio, file, made.text);
      return true;
    });
    if (!path) return;

    // From here on it is saved, also when the rest does not work.
    own.path = path;
    own.file = `${folderOf(kind)}/${path}`;
    const known = await data?.blueprints(kind, 0).catch(() => undefined);
    if (own !== work) return;
    const notes: string[] = [];
    if (folder && !studio) notes.push(await saveLocal(own, folder, own.file));
    if (own !== work) return;
    if (!known?.some((one) => one.path === path))
      notes.push(
        t(
          "Your home does not list it yet. Reload your automations and scripts in Home Assistant, and it does.",
        ),
      );
    draw(own, {
      state: "saved",
      name,
      file: own.file,
      notes,
      canOpen: !!(own.local ?? fileOf(own.file)),
      ...(valid() && {
        use: {
          label:
            kind === "script"
              ? t("Let This Script Use It")
              : t("Let This Automation Use It"),
          about: subject.inFile
            ? t(
                "What you made it from can use the blueprint too, with the values it has now. That changes the file here, and you save it yourself.",
              )
            : t(
                "What you made it from can use the blueprint too, with the values it has now. That changes the draft, and your home gets it when you save.",
              ),
        },
      }),
    });
  }

  // The home has it already, so this never fails the save.
  async function saveLocal(own: Work, folder: WorkspaceFolder, file: string) {
    try {
      own.local = await writeInFolder(folder, file, own.made.text);
      return t("It is in your folder {0} in VS Code too.", folder.name);
    } catch (error) {
      return t(
        "Your home has it, but Spook could not put it in your folder {0}: {1}",
        folder.name,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  async function openDocument({ made }: Work) {
    const doc = await workspace.openTextDocument({
      language: "yaml",
      content: made.text,
    });
    await window.showTextDocument(doc, { preview: false });
  }

  async function openSaved({ file, local }: Work) {
    const uri = local ?? (file && fileOf(file));
    if (!uri) throw new Error(t("The connection changed. Try again."));
    await window.showTextDocument(uri, { preview: false });
  }

  async function use(own: Work) {
    const { subject, source, made, path } = own;
    const { doc, valid, written, start } = subject;
    if (!path) return;
    if (!valid()) throw changed();
    const edit = useEdit(written, source, path, made);
    if (!edit) throw changed();

    const editor = await window.showTextDocument(doc, { preview: false });
    if (!valid()) throw changed();
    const range = new Range(
      doc.positionAt(start + edit.start),
      doc.positionAt(start + edit.end),
    );
    if (!(await editor.edit((change) => change.replace(range, edit.text))))
      throw new Error(t("VS Code could not change the text."));
    own.panel.dispose();
  }

  // What is on the page belongs to the home somebody was at.
  function refresh() {
    if (work && !work.visit()) work.panel.dispose();
  }

  context.subscriptions.push(
    { dispose: () => work?.panel.dispose() },
    commands.registerCommand("spook.makeBlueprint", async () => {
      const editor = window.activeTextEditor;
      try {
        if (!editor || !workspace.isTrusted)
          throw new Error(
            t("Put the cursor in an automation or a script first."),
          );
        await start(editor);
      } catch (error) {
        await reportError(error);
      }
    }),
  );
  return { refresh };
}

const isSecretName = ({ kind, value }: Candidate) =>
  kind === "secret" && String(value).startsWith("!secret ");

function remark(lines: number[], text: string): Remark {
  return { lines, where: linesText(lines), text };
}

// One row for each reason, with every line it is about.
function leftRemarks({ left }: Made) {
  const rows = new Map<string, number[]>();
  for (const one of left) {
    const text = leftText(one);
    rows.set(text, [...(rows.get(text) ?? []), one.line]);
  }
  return [...rows].map(([text, lines]) => remark(lines, text));
}
