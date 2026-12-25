import { MarkdownString } from "vscode";

import type { HomeData } from "../home/home-data.ts";
import { attributeHandle } from "../hover/attribute-link.ts";
import { whyNotQuestion } from "./question.ts";

// Only a home that can answer gets the question.
export function whyNotLink(home: HomeData, id: string) {
  const handle = home.answersWhyNot && attributeHandle(home, id);
  if (!handle) return;
  const args = encodeURIComponent(JSON.stringify([handle]));
  const content = new MarkdownString("$(question) [", true)
    .appendText(whyNotQuestion())
    .appendMarkdown(`](command:spook.whyNotRun?${args})`);
  content.isTrusted = { enabledCommands: ["spook.whyNotRun"] };
  return content;
}
