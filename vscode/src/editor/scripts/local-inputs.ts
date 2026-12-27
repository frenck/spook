import { CompletionItem, CompletionItemKind, type TextDocument } from "vscode";

import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import {
  inputSuggestions,
  reservedActionFields,
} from "../completion/action-fields.ts";
import { fieldItem } from "../completion/completion-items.ts";
import type { CompletionSource } from "../completion/source.ts";
import { lineStart } from "../yaml/lines.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { scriptCallSites } from "./input-sites.ts";

export async function localInputItems(
  doc: TextDocument,
  source: CompletionSource,
  offset: number,
  current: () => boolean,
): Promise<CompletionItem[] | undefined> {
  const { text, start, kind, readScript } = source;
  if (
    !readScript ||
    source.data ||
    (kind !== "automation" && kind !== "script") ||
    !text.includes("script.") ||
    !current() ||
    doc.isClosed
  )
    return;

  // Make a partial key parseable, then require a literal direct call at
  // precisely this position. A script.turn_on target needs registry identity.
  const line = lineStart(text, offset);
  const left = /^ +(\w*)$/.exec(text.slice(line, offset));
  const right = /^\w*(?::[ \t]*|(?=[ \t]*(?:#|\r?\n|$)))/.exec(
    text.slice(offset),
  );
  if (!left || !right) return;
  const from = offset - left[1].length;
  const to = offset + right[0].length;
  const probe = text.slice(0, from) + "__spook_input__: " + text.slice(to);
  const call = scriptCallSites({
    kind,
    text: probe,
    start: 0,
    end: probe.length,
  }).find(
    (site) => !site.entity && site.fields.some((field) => field.start === from),
  );
  if (!call) return;
  const version = doc.version;
  // A script that cannot be read has no fields to suggest.
  const fields = await readScript(call.action).catch(() => undefined);
  if (!fields || !current() || doc.isClosed || doc.version !== version) return;
  const metadata = new Map<string, Record<string, unknown>>();
  for (const [id, field] of Object.entries(fields)) {
    if (
      /^[a-z0-9_]+$/i.test(id) &&
      !reservedActionFields.has(id) &&
      mapping(field)
    )
      metadata.set(id, field);
  }
  const existing = call.fields
    .filter((field) => field.start !== from)
    .map((field) => field.id);
  const range = rangeOf(doc, { start: from, end: to }, start);
  return inputSuggestions(metadata, existing, new Map()).map((field) => {
    const suggestion = fieldItem(field);
    const item = new CompletionItem(
      suggestion.label,
      CompletionItemKind.Property,
    );
    item.range = range;
    item.insertText = suggestion.insertText;
    item.detail = [t("Local script"), suggestion.detail]
      .filter(Boolean)
      .join(" · ");
    item.documentation = suggestion.description;
    if (suggestion.suggestValues && !right[0].includes(":"))
      item.command = {
        command: "editor.action.triggerSuggest",
        title: t("Suggest values"),
      };
    if (suggestion.required) item.sortText = "!" + suggestion.label;
    return item;
  });
}
