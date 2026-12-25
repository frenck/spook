import {
  type Document,
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  type Node,
  visit,
} from "yaml";

import { t } from "../../../i18n.ts";

// Home Assistant loads each include as its own document. Track the nodes
// in source order without expanding an alias or reading a referenced value.
export function aliasAnalysis(doc: Document, cursor?: number) {
  const declarations = new Map<string, Node>();
  const duplicates = new Set<string>();
  const choices: {
    name: string;
    kind: string;
    start: number;
    end: number;
  }[] = [];
  const issues: {
    start: number;
    end: number;
    message: string;
    code: string;
  }[] = [];
  visit(doc, {
    Node(key, node, path) {
      if (!isAlias(node)) {
        if (node.anchor) {
          if (declarations.has(node.anchor)) duplicates.add(node.anchor);
          declarations.set(node.anchor, node);
        }
        return;
      }
      if (!node.range) return;
      const [start, end] = node.range;
      const parent = path.at(-1);
      const list = isSeq(parent);
      const pair = list ? path.at(-2) : parent;
      const merge =
        isPair(pair) &&
        isScalar(pair.key) &&
        pair.key.type === "PLAIN" &&
        pair.key.value === "<<";
      const allowed = (candidate: Node) => {
        if (!merge) return key !== "key" || isScalar(candidate);
        return (
          isMap(candidate) ||
          (!list &&
            isSeq(candidate) &&
            candidate.items.every(
              (item) =>
                isMap(item) ||
                (isAlias(item) && isMap(declarations.get(item.source))),
            ))
        );
      };
      if (cursor !== undefined && cursor > start && cursor <= end) {
        for (const [name, target] of declarations) {
          if (
            !target.range ||
            target.range[1] > start ||
            duplicates.has(name) ||
            !/^[\w-]+$/.test(name) ||
            !allowed(target)
          )
            continue;
          choices.push({
            name,
            kind: isMap(target) ? "mapping" : isSeq(target) ? "list" : "value",
            start: start + 1,
            end,
          });
        }
        return visit.BREAK;
      }
      if (cursor !== undefined || !node.source || duplicates.has(node.source))
        return;
      const target = declarations.get(node.source);
      let message: string | undefined;
      if (!/^[\w-]+$/.test(node.source))
        message = t(
          "Use letters A–Z or a–z, digits, underscores or hyphens in an alias name.",
        );
      else if (!target)
        message = t(
          "Define &{0} earlier in this file. Home Assistant loads included files separately.",
          node.source,
        );
      else if (path.some((ancestor) => ancestor === target))
        message = t("An alias cannot refer to its enclosing anchor.");
      else if (
        merge &&
        !allowed(target) &&
        (!isSeq(target) || list || target.items.some((item) => isScalar(item)))
      )
        message = t("A YAML merge needs a mapping or a list of mappings.");
      if (message)
        issues.push({ start, end, message, code: "alias.reference" });
    },
  });
  return { choices, issues };
}
