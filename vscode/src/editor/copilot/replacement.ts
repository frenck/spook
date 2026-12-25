import * as vscode from "vscode";

import { possibleCredential } from "../configuration/credentials.ts";

// Preserve indentation in fragments. Accept one complete Markdown fence only,
// never a prose answer containing a code block or several alternatives.
export function proposalYaml(raw: string, eol: string) {
  if (raw.length > 100_000 || !raw.trim()) return;
  const normalized = raw.replace(/\r\n?/g, "\n");
  const fenced = /^\s*```(?:ya?ml)?[ \t]*\n([\s\S]*?)\n```\s*$/i.exec(
    normalized,
  );
  const text = fenced ? fenced[1] : normalized;
  if (!text.trim() || /^\s*(?:```|~~~)/m.test(text) || possibleCredential(text))
    return;
  return text.replaceAll("\n", eol);
}

// Validation, staging and review must evaluate exactly the same document,
// including the original line endings and any surrounding selection text.
export function prepareReplacement(input: unknown, active: vscode.TextEditor) {
  if (
    !input ||
    typeof input !== "object" ||
    !("yaml" in input) ||
    typeof input.yaml !== "string" ||
    Object.keys(input).some((k) => k !== "yaml" && k !== "target")
  )
    return;
  const target = "target" in input ? input.target : "document";
  if (target !== "selection" && target !== "document") return;
  const { document: doc, selection } = active;
  const whole = target === "document";
  if (active.selections.length !== 1 || (!whole && selection.isEmpty)) return;
  const eol = doc.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
  const text = proposalYaml(input.yaml, eol);
  if (!text) return;
  const before = doc.getText();
  const start = whole ? 0 : doc.offsetAt(selection.start);
  const end = whole ? before.length : doc.offsetAt(selection.end);
  const replacement =
    whole && before.endsWith(eol) && !text.endsWith(eol) ? text + eol : text;
  const next = before.slice(0, start) + replacement + before.slice(end);
  if (next.length > 1_000_000 || possibleCredential(next)) return;
  return { target, whole, start, end, replacement, next, yaml: input.yaml };
}
