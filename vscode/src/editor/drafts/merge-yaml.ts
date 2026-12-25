import { isMap, isScalar, parseDocument } from "yaml";

import { t } from "../../i18n.ts";
import { documentText } from "../yaml/write.ts";
import { type DocumentKind, parseDraft } from "./draft.ts";
import { editsBetween } from "./merge-plan.ts";

// Patch the local syntax tree so unchanged fields keep their comments and style.
export function mergeYaml(
  text: string,
  kind: DocumentKind,
  resolved: Record<string, unknown>,
) {
  const edits = editsBetween(parseDraft(text, kind), resolved);
  if (!edits.length) return text;
  const document = parseDocument(text, { stringKeys: true, logLevel: "error" });
  for (const edit of edits) {
    if ("order" in edit) {
      const node = document.getIn(edit.path, true);
      if (!isMap(node))
        throw new Error(t("Cannot locate the variables to reorder."));
      const pairs = new Map(
        node.items.map((pair) => [
          isScalar(pair.key) ? pair.key.value : pair.key,
          pair,
        ]),
      );
      node.items = edit.order.map((key) => {
        const pair = pairs.get(key);
        if (!pair)
          throw new Error(t("Cannot preserve the merged variable order."));
        return pair;
      });
      continue;
    }
    const { path, value } = edit;
    if (value === undefined) document.deleteIn(path);
    else
      document.setIn(
        path,
        typeof value === "object" && value !== null
          ? document.createNode(value)
          : value,
      );
  }
  const result = documentText(document, { lineWidth: 0 });
  if (editsBetween(parseDraft(result, kind), resolved).length)
    throw new Error(
      t(
        "The merged YAML changed a value. Compare with Saved to resolve it manually.",
      ),
    );
  return result;
}
