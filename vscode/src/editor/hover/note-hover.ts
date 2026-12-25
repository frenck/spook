import {
  Hover,
  languages,
  MarkdownString,
  Range,
  type TextDocument,
  type Uri,
} from "vscode";
import { isMap, isNode, isScalar, parseDocument } from "yaml";

import { locale, t } from "../../i18n.ts";
import { yamlSelector } from "../completion/source.ts";
import type { Draft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import type { ThingNote, ThingNotes } from "../home/thing-notes.ts";
import type { registerTargetProblems } from "../targets/target-problems.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import { compact } from "./hover-card.ts";

type Resolve = ReturnType<typeof registerTargetProblems>["resolve"];
type Place = {
  kind: TargetKind;
  id: string;
  start: number;
  end: number;
  // The automation or script in this editor, asked about at its alias.
  own?: boolean;
};

// The rest of the hover is there long before this. Notes that take longer come
// along the next time.
const patience = 2000;

// The notes are what other people wrote, so they stay text: no links, and
// nothing to select.
function asText(content: MarkdownString, text: string) {
  const escaped = new MarkdownString("", true).appendText(text).value;
  content.appendMarkdown(
    escaped
      .replaceAll("://", "\\://")
      .replace(/www\./gi, (found) => found.slice(0, -1) + "\\.")
      .replaceAll("@", "\\@"),
  );
}

function day(date: Date) {
  return date.toLocaleDateString(locale, { dateStyle: "medium" });
}

function origin({ writtenBy, writtenAt, changedBy, changedAt }: ThingNote) {
  const parts = [];
  if (writtenAt)
    parts.push(
      writtenBy
        ? t("Written by {0} on {1}", compact(writtenBy, 60), day(writtenAt))
        : t("Written on {0}", day(writtenAt)),
    );
  if (changedAt)
    parts.push(
      changedBy
        ? t("Changed by {0} on {1}", compact(changedBy, 60), day(changedAt))
        : t("Changed on {0}", day(changedAt)),
    );
  return parts.join(" · ");
}

export function notesMarkdown(
  { total, notes }: ThingNotes,
  name: string,
  own = false,
) {
  const content = new MarkdownString("$(note) **", true);
  asText(content, t("Spook notes about {0}", compact(name, 80)));
  content.appendMarkdown("**");
  // An automation can have a note of its own in every part of its YAML.
  if (own)
    content
      .appendMarkdown("  \n")
      .appendText(t("Spook keeps these. They are not part of the YAML."));

  const shown = notes.slice(0, 2);
  for (const note of shown) {
    content.appendMarkdown("\n\n");
    asText(content, note.text);
    const lines = [
      origin(note),
      note.possible
        ? t("This may be about another entity that had this ID before.")
        : "",
    ];
    for (const line of lines.filter(Boolean)) {
      content.appendMarkdown("\n\n_");
      asText(content, line);
      content.appendMarkdown("_");
    }
  }
  if (total > shown.length)
    content
      .appendMarkdown("\n\n")
      .appendText(t("And {0} more.", total - shown.length));
  return content;
}

export function aliasPlace(
  text: string,
  offset: number,
  draft: Draft,
): Place | undefined {
  if (draft.isNew || (draft.kind !== "automation" && draft.kind !== "script"))
    return;
  // Only look in the tree on a line that can be the alias of all of it.
  const from = text.lastIndexOf("\n", offset - 1) + 1;
  if (!/^['"]?alias\b/.test(text.slice(from, from + 10))) return;

  const root = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  }).contents;
  const span = aliasSpan(root, offset);
  return span && { kind: "entity", id: draft.ref.id, ...span, own: true };
}

// Where the alias of all of it is, when that is what somebody is on.
export function aliasSpan(root: unknown, offset: number) {
  if (!isMap(root)) return;
  const pair = root.items.find(
    ({ key }) => isScalar(key) && key.value === "alias",
  );
  const start = isNode(pair?.key) ? pair.key.range?.[0] : undefined;
  if (start === undefined) return;
  const end = isNode(pair?.value) ? pair.value.range?.[1] : undefined;
  if (end === undefined || offset < start || offset > end) return;
  return { start, end };
}

// Whether the home has this. Text from a file can be anything, and only what
// is an ID there goes to the home.
async function knownThing(data: HomeData, { kind, id }: Place) {
  const target = (await data.targets())?.lookup(kind, id);
  if (target) return { name: target.name };
  if (kind !== "entity") return;
  const entity = (await data.entities()).find((entity) => entity.id === id);
  return entity && { name: entity.name };
}

async function inTime<T>(work: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), patience);
  });
  // Without notes there is just nothing to add. The hover is about the thing.
  return Promise.race([work, late])
    .catch(() => undefined)
    .finally(() => clearTimeout(timer));
}

// A hover of its own, so the one about the thing never waits for this.
export function registerNoteHover(
  resolve: Resolve,
  lookup: (uri: Uri) => Draft | undefined,
) {
  return languages.registerHoverProvider(yamlSelector, {
    async provideHover(doc: TextDocument, position, token) {
      const source = await resolve(doc);
      // Finding the place reads all of the YAML, so only when it is of use.
      const notesOn = source?.data.notesOn;
      if (!notesOn || token.isCancellationRequested || !source.current())
        return;

      const offset = doc.offsetAt(position);
      const draft = lookup(doc.uri);
      const place =
        (draft && aliasPlace(doc.getText(), offset, draft)) ??
        [...source.refs, ...source.templates].find(
          ({ start, end }) => start <= offset && offset <= end,
        );
      if (!place) return;

      const found = await inTime(
        knownThing(source.data, place).then(async (thing) => {
          const notes = thing && (await notesOn(place.kind, place.id));
          return notes && { notes, name: thing.name ?? place.id };
        }),
      );
      if (!found || token.isCancellationRequested || !source.current()) return;
      return new Hover(
        notesMarkdown(found.notes, found.name, "own" in place && place.own),
        new Range(doc.positionAt(place.start), doc.positionAt(place.end)),
      );
    },
  });
}
