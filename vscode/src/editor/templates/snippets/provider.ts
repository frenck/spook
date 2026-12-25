import {
  CompletionItem,
  CompletionItemKind,
  type Disposable,
  languages,
  Range,
  SnippetString,
} from "vscode";

import { t } from "../../../i18n.ts";
import type {
  CompletionSource,
  ResolveSource,
} from "../../completion/source.ts";
import { isJinjaFile, templateSelector } from "../source.ts";
import { readsToTheEnd } from "../tags.ts";
import { snippetPosition } from "./position.ts";

const snippets = [
  ["if", "if … endif", "{% if ${1:condition} %}\n  ${2:result}\n{% endif %}$0"],
  [
    "ifelse",
    "if … else … endif",
    "{% if ${1:condition} %}\n  ${2:yes}\n{% else %}\n  ${3:no}\n{% endif %}$0",
  ],
  [
    "for",
    "for … endfor",
    "{% for ${1:item} in ${2:items} %}\n  {{ $1 }}\n{% endfor %}$0",
  ],
  ["set", "set variable", "{% set ${1:name} = ${2:value} %}$0"],
  ["expression", "expression {{ … }}", "{{ ${1:value} }}$0"],
  ["comment", "comment {# … #}", "{# ${1:comment} #}$0"],
];

// Only a file with macros is a place to write one.
const macro = [
  "macro",
  "macro … endmacro",
  "{% macro ${1:name}(${2:value}) %}\n  ${3:result}\n{% endmacro %}$0",
];

function fits({ jinja, kind, text }: CompletionSource, offset: number) {
  if (jinja) return readsToTheEnd(text.slice(0, offset));
  return (
    (kind === "automation" || kind === "script") &&
    snippetPosition(text, offset, kind)
  );
}

export function registerTemplateSnippets(resolve: ResolveSource): Disposable {
  return languages.registerCompletionItemProvider(templateSelector, {
    async provideCompletionItems(doc, position, token) {
      const line = doc.lineAt(position).text;
      const match = /^( *)([a-z]*)$/.exec(line.slice(0, position.character));
      if (!match || line.slice(position.character).trim()) return;
      const [, indent, prefix] = match;
      // In YAML, only keys start in the first column.
      if (!indent && !isJinjaFile(doc.uri.path)) return;
      const offset = doc.offsetAt(position);
      const source = await resolve(doc, offset);
      if (
        !source ||
        token.isCancellationRequested ||
        !source.current() ||
        !fits(source, offset - source.start)
      )
        return;
      const choices = (source.jinja ? [macro, ...snippets] : snippets).filter(
        ([key]) => key.startsWith(prefix),
      );
      const range = new Range(doc.positionAt(offset - prefix.length), position);
      const newline = source.text.includes("\r\n") ? "\r\n" : "\n";
      return choices.map(([key, label, body]) => {
        const item = new CompletionItem(
          key === "set" ? t(label) : label,
          CompletionItemKind.Snippet,
        );
        item.detail = t("Jinja template snippet");
        item.range = range;
        item.filterText = key;
        item.keepWhitespace = true;
        item.insertText = new SnippetString(
          body.replaceAll("\n", newline + indent),
        );
        return item;
      });
    },
  });
}
