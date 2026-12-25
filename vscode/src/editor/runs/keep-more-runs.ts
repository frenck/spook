import {
  commands,
  Selection,
  type TextDocument,
  window,
  workspace,
  WorkspaceEdit,
} from "vscode";
import { isAlias, isMap, isScalar, type Pair, parseDocument } from "yaml";

import { countText, locale, t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { type Draft, parseDraft } from "../drafts/draft.ts";
import { sameContent } from "../drafts/merge-plan.ts";
import { lineStart } from "../yaml/lines.ts";
import type { Edit } from "../yaml/spans.ts";

const choices = [
  [20, "Good for something that runs a few times a day."],
  [50, "Suggested. Good for something that runs every hour."],
  [
    100,
    "Good for something that runs all day long. This takes the most memory.",
  ],
] as const;

export function canKeepMore(keeps: number) {
  return keeps < choices[choices.length - 1][0];
}

export function keepsText(domain: "automation" | "script", keeps: number) {
  return domain === "automation"
    ? countText(
        keeps,
        "Home Assistant keeps the last run of this automation.",
        "Home Assistant keeps the last {0} runs of this automation.",
      )
    : countText(
        keeps,
        "Home Assistant keeps the last run of this script.",
        "Home Assistant keeps the last {0} runs of this script.",
      );
}

export function keepsSource() {
  return t(
    "This number is stored_traces under trace: in the YAML file it comes from.",
  );
}

const key = (pair: Pair) => isScalar(pair.key) && pair.key.value;

// Everything else in the text stays the way somebody wrote it.
function change(text: string, count: number): Edit | undefined {
  const root = parseDocument(text).contents;
  if (!isMap(root) || root.flow) return;
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const setting = "stored_traces: " + count;
  const lineOf = (offset: number) => lineStart(text, offset);
  const indentAt = (offset: number) => text.slice(lineOf(offset), offset);

  const trace = root.items.find((pair) => key(pair) === "trace");
  if (!trace) {
    const first = root.items[0]?.key;
    const indent =
      isScalar(first) && first.range ? indentAt(first.range[0]) : "";
    const gap = !text || text.endsWith("\n") ? "" : newline;
    return {
      start: text.length,
      end: text.length,
      text: `${gap}${indent}trace:${newline}${indent}  ${setting}${newline}`,
    };
  }

  const { value } = trace;
  if (isMap(value) && value.items.length) {
    const own = value.items.find((pair) => key(pair) === "stored_traces");
    if (own) {
      if (!isScalar(own.value) || !own.value.range) return;
      const [start, end] = own.value.range;
      return { start, end, text: (start === end ? " " : "") + count };
    }
    const first = value.items[0].key;
    if (!isScalar(first) || !first.range) return;
    const start = first.range[0];
    const next = value.flow ? ", " : newline + indentAt(start);
    return { start, end: start, text: setting + next };
  }

  // Empty, or nothing at all. An alias is written somewhere else.
  if (isAlias(value) || !isScalar(trace.key) || !trace.key.range) return;
  const colon = text.indexOf(":", trace.key.range[1]) + 1;
  const indent = indentAt(trace.key.range[0]);
  const end = isMap(value) && value.range ? value.range[1] : colon;
  return {
    start: colon,
    end,
    text: `${newline}${indent}  ${setting}`,
  };
}

// The edit for a draft, once it is sure that nothing else changes with it.
export function storedTraces(
  text: string,
  kind: "automation" | "script",
  count: number,
): Edit | undefined {
  const edit = change(text, count);
  if (!edit) return;
  const next = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  // A draft that is not finished yet can hold anything.
  try {
    const before = parseDraft(text, kind);
    const after = parseDraft(next, kind);
    const expected = {
      ...before,
      trace: {
        ...(mapping(before.trace) ? before.trace : {}),
        stored_traces: count,
      },
    };
    if (sameContent(after, expected)) return edit;
  } catch {
    return;
  }
}

export async function keepMoreRuns(
  target: { domain: "automation" | "script"; id: string; keeps: number },
  openDraft: () => Promise<TextDocument | undefined>,
  lookup: (doc: TextDocument) => Draft | undefined,
) {
  const { domain, id, keeps } = target;
  const picked = await window.showQuickPick(
    choices
      .filter(([count]) => count > keeps)
      .map(([count, detail]) => ({
        label: countText(count, "{0} run", "{0} runs"),
        detail: t(detail),
        count,
      })),
    {
      title: t("Keep More Runs…") + " · " + id,
      placeHolder: t(
        "From the next runs on. Runs that are gone do not come back. Home Assistant keeps them in memory.",
      ),
    },
  );
  if (!picked) return;

  const doc = await openDraft();
  const draft = doc && lookup(doc);
  if (!doc || !draft || doc.isClosed) return;

  // First on the screen: somebody can type in it until then, and the edit is
  // only right for the text it was made for.
  const editor = await window.showTextDocument(doc, { preview: false });
  const edit = storedTraces(doc.getText(), domain, picked.count);
  if (!edit)
    throw new Error(
      t(
        "Spook cannot change trace: in this draft. Set stored_traces to {0} under trace: yourself.",
        picked.count.toLocaleString(locale),
      ),
    );

  const changes = new WorkspaceEdit();
  changes.replace(
    doc.uri,
    new Selection(doc.positionAt(edit.start), doc.positionAt(edit.end)),
    edit.text,
  );
  if (!(await workspace.applyEdit(changes))) return;

  const at = doc.positionAt(doc.getText().indexOf("stored_traces", edit.start));
  editor.selection = new Selection(at, at);
  await commands.executeCommand("spook.compareDocument", doc.uri);
}
