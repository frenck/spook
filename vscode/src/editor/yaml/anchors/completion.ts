import {
  CompletionItem,
  CompletionItemKind,
  languages,
  type Position,
  Range,
  type TextDocument,
} from "vscode";

import { t } from "../../../i18n.ts";
import type { ConfigurationFile } from "../../configuration/file-providers.ts";
import { configurationYaml } from "../../configuration/sections.ts";
import { rangeOf } from "../ranges.ts";
import { aliasAnalysis } from "./aliases.ts";
import { read } from "./content.ts";

// Where a new key starts, with or without the first part of a merge.
const mergeStart = /^ *(?:- +)*(<{0,2}|<<: ?)$/;

// Everything a merge can take, for someone who starts a key.
function merges(doc: TextDocument, position: Position) {
  const { text } = doc.lineAt(position);
  const typed = mergeStart.exec(text.slice(0, position.character))?.[1];
  if (typed === undefined || text.slice(position.character).trim()) return [];

  const whole = doc.getText();
  if (!whole.includes("&")) return [];

  // Look at the file as if the merge is there already.
  const at = doc.offsetAt(position);
  const start = at - typed.length;
  const cursor = start + "<<: *x".length;
  const complete = read(whole.slice(0, start) + "<<: *x" + whole.slice(at));
  if (complete.errors.some(({ code }) => code !== "BAD_ALIAS")) return [];

  return aliasAnalysis(complete, cursor).choices.map(({ name, kind }) => {
    const item = new CompletionItem(
      "<<: *" + name,
      CompletionItemKind.Reference,
    );
    item.range = new Range(doc.positionAt(start), position);
    item.detail = t("YAML anchor") + " · " + t(kind);
    // The keys that belong here come first.
    item.sortText = "~" + name;
    return item;
  });
}

export function registerAliasCompletion(local: ConfigurationFile) {
  return languages.registerCompletionItemProvider(
    local.selector,
    {
      async provideCompletionItems(doc, position, token) {
        const before = doc.lineAt(position).text.slice(0, position.character);
        const alias = /\*[\w-]*$/.test(before);
        if (!alias && !mergeStart.test(before)) return;
        const version = doc.version;
        const source = await local.source(doc);
        if (
          !source?.current() ||
          version !== doc.version ||
          token.isCancellationRequested
        )
          return;
        if (!alias) return merges(doc, position);
        const syntax = configurationYaml(doc);
        const offset = doc.offsetAt(position);
        if (
          syntax.errors.some(
            (error) =>
              error.code !== "BAD_ALIAS" || error.pos[0] !== offset - 1,
          )
        )
          return;
        return aliasAnalysis(syntax, offset).choices.map(
          ({ name, kind, start, end }) => {
            const item = new CompletionItem(name, CompletionItemKind.Reference);
            item.range = rangeOf(doc, { start, end });
            item.detail = t("YAML anchor") + " · " + t(kind);
            return item;
          },
        );
      },
    },
    "*",
    "<",
  );
}
