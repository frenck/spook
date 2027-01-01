import { MarkdownString } from "vscode";

import { t } from "../../../i18n.ts";
import { firstOf } from "../../first-of.ts";
import type { Link, Project } from "../project.ts";
import { includeSummary } from "./report.ts";

function describe(tag: string) {
  switch (tag) {
    case "!include":
      return t("Load one YAML file.");
    case "!include_dir_named":
      return t("Use each YAML filename as a key in a mapping.");
    case "!include_dir_merge_named":
      return t("Merge the mappings in these files.");
    case "!include_dir_list":
      return t("Load each nonempty file as one list item.");
    case "!include_dir_merge_list":
      return t("Combine the lists in these files.");
    default:
      return "";
  }
}

// What an include loads, and what is wrong in there.
export function includeCard(link: Link, data: Project) {
  const nested = (data.includeProblems.nested.get(link) ?? []).map(
    (issue) => issue.path + " · " + issue.message,
  );
  const warnings = [
    ...firstOf(nested, 3),
    ...includeSummary(link, data.findings),
  ];

  const body = new MarkdownString("", true);
  body.appendMarkdown(
    (link.directory ? "$(folder)" : "$(file-code)") +
      " **" +
      link.tag +
      "**\n\n",
  );
  body.appendText(describe(link.tag));
  for (const path of link.targets.slice(0, 6)) {
    body.appendMarkdown("\n\n$(file) ");
    body.appendText(path);
  }
  if (link.targets.length > 6)
    body
      .appendMarkdown("\n\n")
      .appendText(t("… {0} more", link.targets.length - 6));
  for (const warning of warnings) {
    body.appendMarkdown("\n\n$(warning) ");
    body.appendText(warning);
  }
  if (link.problem || data.limited) {
    body.appendMarkdown("\n\n$(warning) ");
    body.appendText(
      link.problem ?? t("Only part of the configuration was checked."),
    );
  } else if (link.directory && !link.targets.length)
    body.appendMarkdown("\n\n").appendText(t("No YAML files found."));
  return body;
}
