import {
  type TextDocument,
  type TextEditor,
  type Uri,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import type { Away } from "../../../connection/away.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import type { ResolveSource } from "../../completion/source.ts";
import { checkSectionEdit } from "../../configuration/sections.ts";
import type { Draft } from "../../drafts/draft.ts";
import type { HomeData } from "../../home/home-data.ts";
import type { BlueprintKind } from "../catalog.ts";

export type MakeHost = {
  current: () => Remote | undefined;
  away: () => Away | undefined;
  lookup: (uri: Uri) => Draft | undefined;
  resolve: ResolveSource;
  // Gives a check that fails once the person signs out or chooses another home.
  sameVisit: () => () => boolean;
  // Where a file of the connected home is in VS Code.
  fileOf: (path: string) => Uri | undefined;
  // Whether a folder in VS Code is linked to the connected home.
  linked: (folder: WorkspaceFolder) => boolean;
  // The configuration folder of the home itself, in Studio Code Server.
  studioFolder: () => WorkspaceFolder | undefined;
};

// The automation or script in the editor, for as long as nothing changes it.
export type Subject = {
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

export const changed = () =>
  new Error(
    t(
      "This changed since you started, so nothing is written over it. Make the blueprint again.",
    ),
  );

export async function subjectOf(
  editor: TextEditor,
  { current, lookup, resolve, sameVisit }: MakeHost,
): Promise<Subject> {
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
