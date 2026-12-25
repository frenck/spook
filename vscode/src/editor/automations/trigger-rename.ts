import { isMap, isScalar, isSeq, parseDocument, visit } from "yaml";

import { t } from "../../i18n.ts";
import { optionItem } from "../completion/completion-items.ts";
import { platformRows } from "./automation-rows.ts";
import { type TriggerId, triggerIds } from "./trigger-ids.ts";

export function triggerIdText(original: string, newName: string): string {
  const quote =
    original.startsWith("'") || original.startsWith('"') ? original[0] : "";
  return quote + optionItem({ value: newName }, quote).insertText + quote;
}

// Inspect decoded scalar values so escaped quotes and folded templates count.
// A lookup by key or passing the whole trigger to a helper can also read its ID.
function checkReferences(text: string, ids: TriggerId[]) {
  const doc = parseDocument(text, { stringKeys: true, prettyErrors: false });
  if (!isMap(doc.contents)) throw new Error(t("Cannot read the automation."));
  let found = false;
  visit(doc, {
    Scalar(_, node) {
      const value = node.value;
      if (typeof value !== "string" || !/\{[{%]/u.test(value)) return;
      for (const match of value.matchAll(/(?<![.\w])trigger\b/g)) {
        const rest = value.slice(match.index + match[0].length);
        const field = /^\s*\.\s*(\w+)\b(\s*\()?/.exec(rest);
        if (field && field[1] !== "id" && !field[2]) continue;
        if (/^\s*is\s+(?:not\s+)?defined\b/.test(rest)) continue;
        found = true;
        return visit.BREAK;
      }
    },
  });
  if (found)
    throw new Error(
      t(
        "A template may use trigger.id. Review the template and rename this ID manually.",
      ),
    );
  // Completion may skip an ambiguous value. A rename cannot safely skip one.
  const known = new Set(ids.map((item) => item.start));
  for (const { scope, platform, row } of platformRows(doc.contents)) {
    if (scope !== "condition" || platform !== "trigger") continue;
    const value = row.get("id", true);
    for (const node of isSeq(value) ? value.items : [value]) {
      if (!isScalar(node) || !node.range || !known.has(node.range[0]))
        throw new Error(
          t(
            "Review the non-literal ID in a trigger condition before renaming.",
          ),
        );
    }
  }
}

function edit(text: string, item: TriggerId, name: string, base: number) {
  const { start, end } = item;
  return {
    start: base + start,
    end: base + end,
    text: triggerIdText(text.slice(start, end), name),
  };
}

// The cursor and edits use document offsets. The YAML starts at base.
export function planTriggerRename(
  text: string,
  offset: number,
  newName: string,
  base = 0,
) {
  if (
    !newName ||
    newName !== newName.trim() ||
    /[{}\p{Cc}\u2028\u2029]/u.test(newName)
  )
    throw new Error(
      t("Enter a literal trigger ID without surrounding whitespace."),
    );
  const ids = triggerIds(text);
  if (!ids)
    throw new Error(
      t("Cannot safely identify trigger IDs in this automation."),
    );
  const selected = ids.find(
    ({ start, end }) => base + start <= offset && offset <= base + end,
  );
  if (!selected) throw new Error(t("Place the cursor on a trigger ID."));
  const group = ids.filter((item) => item.id === selected.id);
  if (group.some((item) => item.implicit))
    throw new Error(t("Give the trigger an explicit ID before renaming it."));
  if (!group.some((item) => item.role === "definition"))
    throw new Error(t("No trigger defines this ID."));
  if (newName === selected.id) return [];
  if (ids.some((item) => item.id === newName))
    throw new Error(
      t("This ID is already in use. Choose a different trigger ID."),
    );
  checkReferences(text, ids);
  return group
    .sort((a, b) => a.start - b.start)
    .map((item) => edit(text, item, newName, base));
}
