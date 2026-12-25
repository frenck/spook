import { Hover, Range, type TextDocument } from "vscode";

import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { reservedActionFields } from "../completion/action-fields.ts";
import type { CompletionSource } from "../completion/source.ts";
import { cardMarkdown } from "../hover/hover-markdown.ts";
import { inputCard } from "../hover/input-cards.ts";
import { scriptCallSites } from "./input-sites.ts";

export async function localInputHover(
  doc: TextDocument,
  source: CompletionSource,
  offset: number,
  current: () => boolean,
): Promise<Hover | undefined> {
  const { kind, text, start, readScript } = source;
  if (!readScript || (kind !== "automation" && kind !== "script") || !current())
    return;
  const version = doc.version;
  for (const call of scriptCallSites({
    kind,
    text,
    start: 0,
    end: text.length,
  })) {
    // Resolving a script.turn_on entity to its action requires a live registry.
    if (call.entity) continue;
    const field = call.fields.find(
      (key) => key.start <= offset && offset < key.end,
    );
    if (!field || reservedActionFields.has(field.id)) continue;
    const fields = await readScript(call.action).catch(() => undefined);
    if (
      !fields ||
      !Object.hasOwn(fields, field.id) ||
      !current() ||
      doc.isClosed ||
      doc.version !== version
    )
      return;
    const metadata = fields[field.id];
    if (!mapping(metadata)) return;
    const card = inputCard("action", field.id, metadata);
    card.facts?.unshift({ label: t("Local script"), value: call.action });
    return new Hover(
      cardMarkdown(card),
      new Range(
        doc.positionAt(start + field.start),
        doc.positionAt(start + field.end),
      ),
    );
  }
}
