import {
  Hover,
  languages,
  MarkdownString,
  Range,
  type TextDocument,
} from "vscode";

import { t } from "../../i18n.ts";
import { yamlSelector } from "../completion/source.ts";
import {
  configurationYaml,
  sectionMapping,
} from "../configuration/sections.ts";
import type { HomeData } from "../home/home-data.ts";
import { aliasSpan } from "../hover/note-hover.ts";
import type { Editor } from "./subject.ts";

function tryLink(doc: TextDocument, offset: number) {
  const args = encodeURIComponent(JSON.stringify([doc.uri.toString(), offset]));
  const content = new MarkdownString("$(beaker) [", true)
    .appendText(t("What Would This Do Now?"))
    .appendMarkdown(`](command:spook.tryNow?${args})`);
  content.isTrusted = { enabledCommands: ["spook.tryNow"] };
  return content;
}

// At the alias of an automation or script, also one the home does not have yet.
export function registerTryHover(
  data: () => HomeData | undefined,
  { lookup, resolve }: Editor,
) {
  async function aliasAt(doc: TextDocument, offset: number) {
    const draft = lookup(doc.uri);
    if (draft) {
      if (draft.kind !== "automation" && draft.kind !== "script") return;
      return aliasSpan(configurationYaml(doc).contents, offset);
    }
    if (doc.uri.scheme === "spook") return;
    const source = await resolve(doc);
    if (!source?.current()) return;
    for (const section of source.sections) {
      const span = aliasSpan(sectionMapping(section), offset);
      if (span) return span;
    }
  }

  return languages.registerHoverProvider(yamlSelector, {
    async provideHover(doc, position, token) {
      // Most of what somebody points at is not on such a line at all.
      if (!data()?.canTry || !/\balias\b/.test(doc.lineAt(position).text))
        return;
      const offset = doc.offsetAt(position);
      const span = await aliasAt(doc, offset);
      if (!span || token.isCancellationRequested) return;
      return new Hover(
        tryLink(doc, offset),
        new Range(doc.positionAt(span.start), doc.positionAt(span.end)),
      );
    },
  });
}
