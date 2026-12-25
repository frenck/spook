import { isScalar, type Scalar, type YAMLMap } from "yaml";

import { t } from "../../../i18n.ts";
import { typo } from "../../validation/input-schema.ts";
import { selectorHelp } from "./selector-help.ts";
import { nestedSchema } from "./selector-nested.ts";
import {
  type SelectorLevel,
  selectorLevels,
  type SelectorScope,
} from "./selector-position.ts";
import { selectorValues } from "./selector-values.ts";

type Problem = {
  code: `${SelectorScope}.selector`;
  start: number;
  end: number;
  message: string;
  replacements?: string[];
  uncertain?: boolean;
};

function literal(node: unknown): node is Scalar<string> {
  return (
    isScalar(node) &&
    typeof node.value === "string" &&
    !node.tag &&
    !node.anchor &&
    !node.type?.startsWith("BLOCK_")
  );
}

function flag(value: Scalar<string>) {
  const word = value.value.toLowerCase().trim();
  if (["1", "true", "yes", "on", "enable"].includes(word)) return true;
  if (["0", "false", "no", "off", "disable"].includes(word)) return false;
}

export function selectorProblems(
  text: string,
  scope: SelectorScope = "blueprint",
) {
  const result: Problem[] = [];
  if (!text.includes("selector")) return result;
  function issue(
    node: unknown,
    message: string,
    choices?: string[],
    uncertain = false,
  ) {
    if (!literal(node) || !node.range) return;
    const [start, end] = node.range;
    if (start === end) return;
    const replacements = choices
      ?.filter((choice) => typo(node.value.toLowerCase(), choice))
      .slice(0, 4);
    result.push({
      code: `${scope}.selector`,
      start,
      end,
      message,
      ...(uncertain && { uncertain }),
      ...(replacements?.length && { replacements }),
    });
  }
  function checkMissing(
    type: string,
    owner: Scalar | undefined,
    present: (name: string) => boolean,
  ) {
    const missing = selectorHelp(type)
      .filter((field) => field.required && !present(field.name))
      .map((field) => field.name)
      .join(t(" and "));
    if (!missing) return;
    issue(
      owner,
      nestedSchema(type)
        ? t("Add {0} here.", missing)
        : t("The {0} selector requires {1}.", type, missing),
    );
  }

  function checkOptions(map: YAMLMap, type: string, place: string) {
    const options = selectorHelp(type);
    const fields = new Map(
      map.items.map((pair) => [String((pair.key as Scalar).value), pair.value]),
    );
    for (const pair of map.items) {
      if (!literal(pair.key)) continue;
      const name = pair.key.value;
      if (!options.some((field) => field.name === name)) {
        issue(
          pair.key,
          nestedSchema(type)
            ? t("Unknown option in {0}.", place)
            : t("Unknown option for the {0} selector.", type),
          options
            .filter((field) => !field.legacy && !fields.has(field.name))
            .map((field) => field.name),
          true,
        );
        continue;
      }
      const node = pair.value;
      if (
        !literal(node) ||
        !node.value ||
        node.value.includes("{{") ||
        node.value.includes("{%")
      )
        continue;
      const choices = selectorValues(type, name);
      if (!choices.length || (type === "number" && name === "step")) continue;
      if (choices[0] === "true") {
        const strict =
          name === "read_only" ||
          ["text", "object", "object field", "location"].includes(type);
        const plain = node.type === "PLAIN";
        if (
          strict &&
          (!plain || !/^(?:true|false|on|off|yes|no)$/i.test(node.value))
        ) {
          issue(node, t("Use an unquoted boolean for {0}.", name), choices);
        } else if (
          !strict &&
          flag(node) === undefined &&
          (!plain || /^[a-z]+$/i.test(node.value))
        ) {
          issue(node, t("Expected a boolean for {0}.", name), choices);
        }
        if (name === "reorder" && flag(node)) {
          const multiple = fields.get("multiple");
          if (
            !fields.has("multiple") ||
            (literal(multiple) && flag(multiple) === false)
          )
            issue(node, t("Reordering requires multiple to be true."));
        }
        continue;
      }
      if (!choices.includes(node.value)) {
        issue(
          node,
          t("Expected {0} for {1}.{2}.", choices.join(", "), type, name),
          choices,
        );
      } else if (
        type === "number" &&
        name === "mode" &&
        node.value === "slider" &&
        (!fields.has("min") || !fields.has("max"))
      ) {
        issue(node, t("Slider mode requires both min and max."));
      }
    }
  }

  function checkType({ map, choice }: SelectorLevel) {
    if (map.items.length !== 1) {
      for (const { key } of map.items.slice(1))
        issue(
          key,
          scope === "script"
            ? t("A field can have only one selector type.")
            : t("An input can have only one selector type."),
        );
      return;
    }
    const { key, value } = map.items[0];
    if (!literal(key)) return;
    const type = key.value;
    if (choice && type === "choose") {
      issue(key, t("A choose selector cannot contain another one."));
      return;
    }

    // Newer versions of Home Assistant can add selector types and options.
    if (!selectorHelp(type).length) {
      issue(
        key,
        scope === "script"
          ? t("Unknown script field selector.")
          : t("Unknown blueprint selector."),
        selectorHelp()
          .filter((item) => !item.legacy)
          .map((item) => item.name),
        true,
      );
      return;
    }

    // A selector with options gets a turn of its own, one level further.
    if (
      literal(value) &&
      value.type === "PLAIN" &&
      /^(null|~)?$/i.test(value.value)
    )
      checkMissing(type, key, () => false);
  }

  for (const level of selectorLevels(text, scope)) {
    const { map, selector } = level;
    if (map.items.some(({ key }) => !literal(key))) continue;
    if (selector) {
      checkMissing(selector, level.owner, (name) => map.has(name));
      checkOptions(map, selector, level.name ?? selector);
      continue;
    }

    checkType(level);
  }
  return result;
}
