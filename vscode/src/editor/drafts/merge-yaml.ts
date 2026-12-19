import { parseDocument } from "yaml";
import { parseDraft, type DocumentKind } from "./draft.ts";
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
  for (const { path, value } of edits) {
    if (value === undefined) document.deleteIn(path);
    else
      document.setIn(
        path,
        typeof value === "object" && value !== null
          ? document.createNode(value)
          : value,
      );
  }
  const result = document.toString({ lineWidth: 0 });
  if (editsBetween(parseDraft(result, kind), resolved).length)
    throw new Error(
      "The merged YAML changed a value. Compare with Saved to resolve it manually.",
    );
  return result;
}
