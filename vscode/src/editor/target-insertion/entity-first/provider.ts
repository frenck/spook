import {
  CompletionItem,
  CompletionItemKind,
  CompletionList,
  languages,
  Range,
  SnippetString,
} from "vscode";
import { t } from "../../../i18n.ts";
import { yamlSelector, type ResolveSource } from "../../completion/source.ts";
import { spokenChoices, spokenStep } from "./steps.ts";

// People think of the lamp first and of light.turn_on second. Let them type
// its name where a step starts, and offer what can be done with it.
export function registerEntityFirst(resolve: ResolveSource) {
  return languages.registerCompletionItemProvider(
    yamlSelector,
    {
      async provideCompletionItems(doc, position, token) {
        const cursor = doc.offsetAt(position);
        const source = await resolve(doc, cursor);
        const stale = () => token.isCancellationRequested || !source?.current();
        if (!source?.data || stale()) return;
        const spoken = spokenStep(source, cursor);
        if (!spoken) return;
        const choices = await spokenChoices(source.data, spoken).catch(
          () => [],
        );
        if (stale()) return;

        const range = new Range(doc.positionAt(spoken.slot.start), position);
        // The words were matched already, in any order. VS Code would only
        // accept them in the order of the label.
        const filterText = doc.getText(range);
        const items = choices.map((choice, index) => {
          const { entity, name, action, operation, snippet } = choice;
          const item = new CompletionItem(
            { label: name + " · " + operation, description: entity },
            CompletionItemKind.Event,
          );
          item.detail = t("New step with {0}", action);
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
    " ",
  );
}
