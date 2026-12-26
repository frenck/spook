import { languages, Range, SelectionRange } from "vscode";

import type { ConfigurationFile } from "../configuration/file-providers.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { selectionRanges } from "./selection.ts";

export function registerSelection(local?: ConfigurationFile) {
  return languages.registerSelectionRangeProvider(
    local?.selector ?? { scheme: "spook" },
    {
      async provideSelectionRanges(doc, positions, token) {
        if (local && !(await local.source(doc))) return;
        if (token.isCancellationRequested) return;
        const chains = selectionRanges(
          doc.getText(),
          positions.map((position) => doc.offsetAt(position)),
        );
        return chains.map((chain, index) => {
          const position = positions[index];
          const word = doc.getWordRangeAtPosition(position);
          let selection: SelectionRange | undefined;
          for (const span of chain.reverse()) {
            const range = rangeOf(doc, span);
            selection = new SelectionRange(range, selection);
          }
          if (
            word &&
            (!selection ||
              (selection.range.contains(word) &&
                !selection.range.isEqual(word)))
          )
            return new SelectionRange(word, selection);
          return selection ?? new SelectionRange(new Range(position, position));
        });
      },
    },
  );
}
