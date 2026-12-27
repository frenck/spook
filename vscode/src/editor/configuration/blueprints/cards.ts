import { MarkdownString } from "vscode";

import { t } from "../../../i18n.ts";
import type { Blueprint, BlueprintInput } from "./inputs.ts";

export function inputCard(name: string, input: BlueprintInput) {
  const body = new MarkdownString(
    "$(symbol-parameter) **" + t("Blueprint input") + "**\n\n",
    true,
  );
  body.appendText(input.name === name ? name : input.name + " · " + name);
  body.appendMarkdown("\n\n$(settings-gear) ");
  body.appendText(
    [
      input.selector,
      input.section,
      input.required ? t("Required") : t("Optional"),
    ]
      .filter(Boolean)
      .join(" · "),
  );
  if (input.description) {
    body.appendMarkdown("\n\n");
    body.appendText(input.description.slice(0, 400));
  }
  return body;
}

export function pathCard(path: string, model: Blueprint) {
  const body = new MarkdownString(
    "$(file-code) **" + t("Blueprint") + "**",
    true,
  );
  if (model.name)
    body.appendMarkdown("  ·  ").appendText(model.name.slice(0, 120));
  body.appendMarkdown("\n\n").appendText(path);
  if (model.description)
    body.appendMarkdown("\n\n").appendText(model.description.slice(0, 400));
  return body;
}
