import { t } from "../../../i18n.ts";
import { isMap, isScalar, type Scalar } from "yaml";
import { typo } from "../../validation/input-schema.ts";
import { selectorHelp } from "./selector-help.ts";
import { selectorMaps, type SelectorScope } from "./selector-position.ts";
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
  for (const map of selectorMaps(text, scope)) {
    if (map.items.some(({ key }) => !literal(key))) continue;
    if (map.items.length !== 1) {
      for (const { key } of map.items.slice(1))
        issue(
          key,
          scope === "script"
            ? t("A field can have only one selector type.")
            : t("An input can have only one selector type."),
        );
      continue;
    }
    const { key, value } = map.items[0];
    if (!literal(key)) continue;
    const type = key.value;
    const options = selectorHelp(type);
    // Newer versions of Home Assistant can add selector types and options.
    if (!options.length) {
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
      continue;
    }
    const empty =
      literal(value) &&
      value.type === "PLAIN" &&
      /^(null|~)?$/i.test(value.value);
    if (
      !empty &&
      (!isMap(value) || value.anchor || value.tag || value.has("<<"))
    )
      continue;
    const pairs = isMap(value) ? value.items : [];
    if (pairs.some((pair) => !literal(pair.key))) continue;
    const fields = new Map(
      pairs.map((pair) => [String((pair.key as Scalar).value), pair.value]),
    );
    const missing = options.filter(
      (field) => field.required && !fields.has(field.name),
    );
    if (missing.length)
      issue(
        key,
        t(
          "The {0} selector requires {1}.",
          type,
          missing.map((field) => field.name).join(t(" and ")),
        ),
      );
    for (const pair of pairs) {
      if (!literal(pair.key)) continue;
      const name = pair.key.value;
      if (!options.some((field) => field.name === name)) {
        issue(
          pair.key,
          t("Unknown option for the {0} selector.", type),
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
          name === "read_only" || ["text", "object", "location"].includes(type);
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
  return result;
}
