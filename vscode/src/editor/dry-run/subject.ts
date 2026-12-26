import {
  Range,
  type TextDocument,
  type TextDocumentContentChangeEvent,
  type Uri,
  window,
  workspace,
} from "vscode";
import { isMap, isScalar, visit, type YAMLMap } from "yaml";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { messageOf } from "../../protocol/values.ts";
import type { AutomationRow } from "../automations/written-automations.ts";
import { checkSections } from "../configuration/check-sections.ts";
import {
  type ConfigurationDocument,
  configurationYaml,
  type Section,
  sectionMapping,
} from "../configuration/sections.ts";
import { type Draft, parseDraft, parseMapping } from "../drafts/draft.ts";
import { followAutomation } from "../simulation/follow.ts";
import { parseYaml } from "../yaml/parse.ts";
import type { Span } from "../yaml/spans.ts";
import type { Kind } from "./facts.ts";
import { problemSpan, stepSpan } from "./lines.ts";
import type { Spot } from "./story.ts";

type Config = Record<string, unknown>;

// The text of one moment, with what the home is asked about it.
export type SubjectText = {
  text: string;
  // Where it starts in its document.
  start: number;
  config: Config;
  key?: string;
};

// What the answer calls the version that is not saved.
export type Where = "draft" | "file" | "suggestion";

// The automation or script an answer is about, in a draft or in a file.
export type Subject = {
  uri: Uri;
  kind: Kind;
  where: Where;
  // Its text as it is now. Throws what is wrong, with the place where it is
  // when that is known.
  read: () => Promise<SubjectText>;
  // The version it was made from, when that is the one with this revision.
  saved: (revision: string) => Config | undefined;
  moved: (changes: readonly TextDocumentContentChangeEvent[]) => void;
  same: (other: Subject) => boolean;
};

// There is nothing to ask about any more. The message is for the person asking.
export class Gone extends Error {}

export class Mistake extends Error {
  readonly text: string;
  readonly at?: number;

  constructor(message: string, text: string, at?: number) {
    super(message);
    this.text = text;
    this.at = at;
  }
}

export type Editor = {
  lookup: (uri: Uri) => Draft | undefined;
  resolve: (
    doc: TextDocument,
  ) => Promise<{ sections: Section[]; current(): boolean } | undefined>;
};

const isKind = (kind: string): kind is Kind =>
  kind === "automation" || kind === "script";

// Where the YAML stops making sense, for a line to go to.
function syntaxProblem(text: string) {
  const { errors, warnings } = parseYaml(text);
  return (errors[0] ?? warnings[0])?.pos[0];
}

function configOf(text: string, parse: () => Config, start = 0) {
  try {
    return parse();
  } catch (error) {
    const at = syntaxProblem(text);
    throw new Mistake(
      messageOf(error, String(error)),
      text,
      at === undefined ? undefined : start + at,
    );
  }
}

// A line that is not finished can make the whole file unreadable. The file
// is parsed already, so what is wrong and where is known.
function checkFile(doc: TextDocument) {
  const [problem] = configurationYaml(doc).errors;
  if (!problem) return;
  const at = problem.pos[0];
  const { line, character } = doc.positionAt(at);
  throw new Mistake(
    t(
      "Check the YAML at line {0}, column {1}. See Problems for details.",
      line + 1,
      character + 1,
    ),
    doc.getText(),
    at,
  );
}

function draftSubject(
  uri: Uri,
  kind: Kind,
  home: string,
  editor: Editor,
): Subject {
  return {
    uri,
    kind,
    where: "draft",
    async read() {
      const doc = await workspace.openTextDocument(uri);
      const draft = editor.lookup(uri);
      if (draft?.home !== home)
        throw new Gone(t("This draft is no longer open."));
      const text = doc.getText();
      return {
        text,
        start: 0,
        config: configOf(text, () => parseDraft(text, kind)),
        // A new draft has only a key of our own, that no home knows.
        ...(!draft.isNew && { key: draft.key }),
      };
    },
    saved(revision) {
      const draft = editor.lookup(uri);
      if (draft?.revision !== revision || draft.original === undefined) return;
      try {
        return parseDraft(draft.original, kind);
      } catch {
        // Without it, a step has a number and no name.
      }
    },
    moved() {},
    same: (other) =>
      other.where === "draft" && other.uri.toString() === uri.toString(),
  };
}

// A change the chat suggested for a draft, while its review is open.
export function suggestedSubject(
  uri: Uri,
  draft: Draft,
  text: () => string | undefined,
  editor: Editor,
  of: Uri,
): Subject {
  if (!isKind(draft.kind))
    throw new Error(t("Open an automation or script first."));
  const about = draftSubject(of, draft.kind, draft.home, editor);
  return {
    ...about,
    uri,
    where: "suggestion",
    async read() {
      const suggested = text();
      if (suggested === undefined)
        throw new Gone(t("This suggested change is no longer open."));
      return {
        text: suggested,
        start: 0,
        config: configOf(suggested, () => parseDraft(suggested, about.kind)),
        ...(!draft.isNew && { key: draft.key }),
      };
    },
    same: (other) => other.uri.toString() === uri.toString(),
  };
}

// A script in a file has its key above it, not in it.
function scriptKey(doc: ConfigurationDocument, script: YAMLMap) {
  let key: string | undefined;
  visit(configurationYaml(doc), {
    Pair(_, pair) {
      if (pair.value !== script) return;
      if (isScalar(pair.key)) key = String(pair.key.value);
      return visit.BREAK;
    },
  });
  return key;
}

function rowOf(section: Section) {
  const row = sectionMapping(section);
  return row && { start: section.start, end: section.end, row };
}

function fileSubject(
  uri: Uri,
  kind: Kind,
  first: AutomationRow,
  editor: Editor,
): Subject {
  const follow = followAutomation(first, false);

  async function find(doc: TextDocument) {
    const source = await editor.resolve(doc);
    if (!source?.current())
      throw new Gone(t("This file is no longer linked to this home."));
    checkFile(doc);
    const sections = source.sections.filter((section) => section.kind === kind);
    const row = follow.find(
      sections.flatMap((section) => rowOf(section) ?? []),
    );
    const section = sections.find((one) => row && sectionMapping(one) === row);
    if (!row || !section)
      throw new Gone(
        kind === "script"
          ? t("Spook can no longer find this script in the file.")
          : t("Spook can no longer find this automation in the file."),
      );
    if (!checkSections(doc, [section]).length) throw new Gone(cannotRead());
    return { section, row };
  }

  return {
    uri,
    kind,
    where: "file",
    async read() {
      const doc = await workspace.openTextDocument(uri);
      const { section, row } = await find(doc);
      const { text, start } = section;
      const config = configOf(text, () => parseMapping(text), start);
      let key = scriptKey(doc, row);
      if (kind === "automation") {
        key = undefined;
        if (typeof config.id === "string" || typeof config.id === "number")
          key = String(config.id);
        delete config.id;
      }
      return { text, start, config, ...(key !== undefined && { key }) };
    },
    saved: () => undefined,
    moved: follow.moved,
    same: () => false,
  };
}

const cannotRead = () =>
  t(
    "Place the cursor in a linked automation or script without tags, anchors, aliases, blueprints or apparent credentials.",
  );

// What the cursor is in. Throws why there is nothing to ask about.
export async function subjectAt(
  remote: Remote,
  doc: TextDocument,
  offset: number,
  editor: Editor,
): Promise<Subject> {
  const draft = editor.lookup(doc.uri);
  if (doc.uri.scheme === "spook" || draft) {
    if (!draft || !isKind(draft.kind))
      throw new Error(t("Open an automation or script first."));
    if (draft.home !== remote.home)
      throw new Error(t("Connect to the home that owns this draft first."));
    return draftSubject(doc.uri, draft.kind, draft.home, editor);
  }

  const source = await editor.resolve(doc);
  const matches = source?.sections.filter(
    ({ start, end }) => start <= offset && offset <= end,
  );
  // Halfway a line there is nothing to find yet, and this says where.
  if (source && !matches?.length) checkFile(doc);
  const section = matches?.length === 1 && checkSections(doc, matches)[0];
  const row = section && rowOf(section);
  if (!row || !isMap(row.row)) throw new Error(cannotRead());
  return fileSubject(doc.uri, section.kind, row, editor);
}

export function nameOf({ config }: Pick<SubjectText, "config">) {
  const { alias } = config;
  return typeof alias === "string" && alias.trim() ? alias.trim() : undefined;
}

// What is written now, also when it is no YAML. Undefined when it is gone.
export async function textOf(subject: Subject) {
  try {
    return (await subject.read()).text;
  } catch (error) {
    return error instanceof Mistake ? error.text : undefined;
  }
}

// Goes to a step of the answer, or to what is wrong, in the text as it is now.
export async function showSpot(
  subject: Subject,
  asked: string,
  spot: Spot | { offset: number },
  valid: () => boolean,
) {
  let start: number | undefined;
  if ("offset" in spot) {
    if ((await textOf(subject)) === asked) start = spot.offset;
  } else {
    const now = await subject.read();
    let span: Span | undefined;
    if ("step" in spot)
      span = stepSpan(asked, now.text, subject.kind, spot.step);
    else if (asked === now.text) span = problemSpan(now.text, spot.yaml);
    if (span) start = now.start + span.start;
  }
  if (!valid()) return;
  if (start === undefined) {
    void window.showInformationMessage(
      t("That place changed or moved since this answer."),
    );
    return;
  }

  const doc = await workspace.openTextDocument(subject.uri);
  if (!valid()) return;
  const position = doc.positionAt(start);
  await window.showTextDocument(doc, {
    preview: false,
    selection: new Range(position, position),
  });
}
