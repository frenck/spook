import { MarkdownString } from "vscode";

import { type Away, awayNotice } from "../../../connection/away.ts";
import { compareNames, countText, t } from "../../../i18n.ts";
import { compact } from "../../hover/hover-card.ts";
import { countWords, type ReachedEntities } from "../reach/words.ts";
import type { TargetReference } from "../target-references.ts";
import type { Target, TargetKind } from "../target-registry.ts";
import type { TargetPlace } from "./place.ts";

type Registry = {
  lookup(kind: TargetKind, id: string): Pick<Target, "name"> | undefined;
};

const shown = 10;

// The entities behind a number, for a hover over it or over the ID it is about.
export function reachedCard(
  { kind, id }: TargetReference,
  reached: ReachedEntities,
  registry: Registry,
  away?: Away,
  // Where the full list is about, when there is one to open.
  place?: TargetPlace,
) {
  const content = new MarkdownString("**", true);
  content
    .appendText(compact(registry.lookup(kind, id)?.name ?? id, 80))
    .appendMarkdown("**  ·  ")
    .appendText(countWords(reached));

  const names = reached.ids
    .map((id) => registry.lookup("entity", id)?.name ?? id)
    .sort(compareNames);
  names.slice(0, shown).forEach((name, index) => {
    content.appendMarkdown(index ? "\n- " : "\n\n- ");
    content.appendText(compact(name, 80));
  });
  const more = names.length - shown;
  if (more > 0)
    content
      .appendMarkdown("\n\n")
      .appendText(
        countText(more, "{0} more is not shown.", "{0} more are not shown."),
      );
  if (away) content.appendMarkdown("\n\n").appendText(awayNotice(away));

  // The full list comes from the home, so without it there is nothing to open.
  if (!place || away || !reached.ids.length) return content;
  const command = "spook.explainTarget";
  const args = encodeURIComponent(JSON.stringify([place]));
  content
    .appendMarkdown("\n\n$(target) [")
    .appendText(t("Show which entities this reaches…"))
    .appendMarkdown(`](command:${command}?${args})`);
  content.isTrusted = { enabledCommands: [command] };
  return content;
}
