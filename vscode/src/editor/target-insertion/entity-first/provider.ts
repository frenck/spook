import {
  CompletionItem,
  CompletionItemKind,
  CompletionList,
  languages,
  Range,
  SnippetString,
} from "vscode";

import { t } from "../../../i18n.ts";
import { noSuggestions } from "../../completion/no-suggestions.ts";
import { type ResolveSource, yamlSelector } from "../../completion/source.ts";
import type { HomeData } from "../../home/home-data.ts";
import { stepChoices } from "./more-steps.ts";
import { rowSnippet, spokenRows } from "./rows.ts";
import { speaks, type SpokenQuery, spokenStep } from "./steps.ts";
import { spokenTime, spokenTimes } from "./times.ts";

type Choice = {
  label: string;
  description?: string;
  detail?: string;
  snippet: string;
};

const roles = { trigger: "New trigger", condition: "New condition" } as const;

async function choicesFor(
  data: HomeData | undefined,
  spoken: SpokenQuery,
): Promise<Choice[]> {
  const { query, slot } = spoken;
  const moments = spokenTimes(query, slot.kind).map(({ label, lines }) => ({
    label,
    description: lines[0],
    snippet: rowSnippet(lines, slot.indent),
  }));
  if (!data || !query || spokenTime(query, slot.kind)) return moments;
  return [...(await entityChoices(data, spoken)), ...moments];
}

async function entityChoices(
  data: HomeData,
  spoken: SpokenQuery,
): Promise<Choice[]> {
  const { slot } = spoken;

  const rows = await spokenRows(data, spoken);
  if (rows.length || slot.kind !== "action")
    return rows.map(({ entity, name, state, snippet }) => ({
      label: name + " · " + state,
      description: entity,
      detail: t(slot.kind === "action" ? "New step" : roles[slot.kind]),
      snippet,
    }));

  return (await stepChoices(data, spoken)).map(
    ({ entity, name, action, operation, snippet }) => ({
      label: name + " · " + operation,
      description: entity,
      detail: t("New step with {0}", action),
      snippet,
    }),
  );
}

// People think of the lamp first and of light.turn_on second. Let them type
// its name where a row starts, and offer what can be done with it.
export function registerEntityFirst(resolve: ResolveSource) {
  return languages.registerCompletionItemProvider(
    yamlSelector,
    {
      async provideCompletionItems(doc, position, token) {
        // Every line with a space or a colon gets here. Most say nothing.
        const line = doc.lineAt(position).text.slice(0, position.character);
        if (!speaks(line)) return;
        const cursor = doc.offsetAt(position);
        const source = await resolve(doc, cursor);
        if (token.isCancellationRequested || !source?.current()) return;
        const spoken = spokenStep(source, cursor);
        if (!spoken) return;
        const choices = await choicesFor(source.data, spoken).catch(
          noSuggestions,
        );
        if (token.isCancellationRequested || !source.current()) return;

        const range = new Range(doc.positionAt(spoken.slot.start), position);
        // The words were matched already, in any order. VS Code would only
        // accept them in the order of the label.
        const filterText = doc.getText(range);
        const items = choices.map((choice, index) => {
          const { label, description, detail, snippet } = choice;
          const item = new CompletionItem(
            { label, description },
            CompletionItemKind.Event,
          );
          item.detail = detail;
          item.range = range;
          item.filterText = filterText;
          item.sortText = "~" + String(index).padStart(3, "0");
          item.insertText = new SnippetString(snippet);
          item.keepWhitespace = true;
          return item;
        });
        // Look again with every letter, also when there is nothing yet.
        return new CompletionList(items, true);
      },
    },
    // A percent or degree sign ends a word, and would close the list.
    ...[" ", ":", "%", "°"],
  );
}
