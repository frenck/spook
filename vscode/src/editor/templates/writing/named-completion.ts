import {
  CompletionItem,
  CompletionItemKind,
  CompletionList,
  languages,
  Range,
} from "vscode";

import { t } from "../../../i18n.ts";
import type { ResolveSource } from "../../completion/source.ts";
import { templateSelector } from "../source.ts";
import { namedTemplate, namesSomething, templateChoices } from "./named.ts";

// The name of a lamp or a sensor is easier to remember than its ID and the
// function that reads it. Offer both for that name.
export function registerNamedTemplates(resolve: ResolveSource) {
  return languages.registerCompletionItemProvider(
    templateSelector,
    {
      async provideCompletionItems(doc, position, token) {
        const line = doc.lineAt(position).text;
        const { character } = position;
        if (!namesSomething(line.slice(0, character), line.slice(character)))
          return;
        const cursor = doc.offsetAt(position);
        const source = await resolve(doc, cursor);
        if (token.isCancellationRequested || !source?.current()) return;
        if (!source.data) return;
        const named = namedTemplate(source, cursor - source.start);
        if (!named) return;
        const choices = await templateChoices(source.data, named).catch(
          () => [],
        );
        if (token.isCancellationRequested || !source.current()) return;

        const start = doc.positionAt(source.start + named.start);
        const range = new Range(start, position);
        // The words were matched already, in any order.
        const filterText = doc.getText(range);
        const items = choices.map(({ entity, name, state, code }, index) => {
          const item = new CompletionItem(
            { label: state ? name + " · " + state : name, description: code },
            CompletionItemKind.Event,
          );
          item.detail = t("Template for {0}", entity);
          item.range = range;
          item.filterText = filterText;
          item.sortText = "~" + String(index).padStart(3, "0");
          item.insertText = code;
          return item;
        });
        // Look again with every letter, also when there is nothing yet.
        return new CompletionList(items, true);
      },
    },
    " ",
  );
}
