import { CST, Parser } from "yaml";

import { t } from "../../../i18n.ts";
import type { HoverCard } from "../../hover/hover-card.ts";

const splitting = "/docs/configuration/splitting_configuration/";
const directories = splitting + "#including-entire-directories";
const tags: Record<string, [label: string, description: string, docs: string]> =
  {
    "!include": [
      t("Include a file"),
      t(
        "Load the YAML from another file here. Relative paths start in the folder containing this file.",
      ),
      splitting,
    ],
    "!include_dir_list": [
      t("One list item per file"),
      t(
        "Build a list from the .yaml files in this folder and its subfolders. Each nonempty file contributes one item.",
      ),
      directories,
    ],
    "!include_dir_merge_list": [
      t("Combine lists"),
      t(
        "Combine the items from all the .yaml files in this folder and its subfolders into one list. Each file should contain a list.",
      ),
      directories,
    ],
    "!include_dir_named": [
      t("Use filenames as keys"),
      t(
        "Build a mapping from the .yaml files in this folder and its subfolders. Each filename without its extension becomes a key, so names must be unique.",
      ),
      directories,
    ],
    "!include_dir_merge_named": [
      t("Combine mappings"),
      t(
        "Merge the top-level keys from the .yaml files in this folder and its subfolders into one mapping. Later values replace earlier ones for the same key.",
      ),
      directories,
    ],
    "!secret": [
      t("Look up a secret"),
      t(
        "Read a value by name from secrets.yaml. Home Assistant checks this folder first, then its parents up to the configuration folder.",
      ),
      "/docs/configuration/secrets/",
    ],
    "!env_var": [
      t("Read an environment variable"),
      t(
        "Use an environment variable available to Home Assistant. Add a space and a default value after the variable name to use when it is unset.",
      ),
      "/docs/configuration/yaml/#environment-variables",
    ],
    "!input": [
      t("Use a blueprint input"),
      t(
        "Insert the value of a named blueprint input here. To use it in a template, first assign it to a variable.",
      ),
      "/docs/blueprint/schema/#blueprint-inputs",
    ],
  };

export function tagChoices(blueprint: boolean) {
  return Object.entries(tags)
    .filter(([name]) => blueprint || name !== "!input")
    .map(([name, [title, description, docs]]) => ({
      name,
      title,
      description,
      docs,
    }));
}

type TagHover = { start: number; end: number; card: HoverCard };

export function configurationTag(
  text: string,
  offset: number,
): TagHover | undefined {
  // Avoid parsing ordinary keys and values on every mouse movement.
  if (!/![a-z_]*$/.test(text.slice(Math.max(0, offset - 24), offset + 1)))
    return;
  for (const doc of new Parser().parse(text)) {
    if (doc.type !== "document") continue;
    let result: TagHover | undefined;
    CST.visit(doc, (item) => {
      // A mapping value's tag follows the colon. For sequence items and
      // document roots it precedes the value. Never read or resolve the value.
      for (const token of item.sep ?? item.start) {
        if (token.type !== "tag" || !Object.hasOwn(tags, token.source))
          continue;
        const { offset: start, source: title } = token;
        const end = start + title.length;
        if (offset < start || offset >= end) continue;
        const [value, description, docs] = tags[title];
        result = {
          start,
          end,
          card: { kind: "label", title, value, description, docs },
        };
        return CST.visit.BREAK;
      }
    });
    if (result) return result;
  }
}
