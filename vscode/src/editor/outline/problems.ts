import type { Diagnostic, DiagnosticSeverity, TextDocument } from "vscode";

import { compareText, t } from "../../i18n.ts";
import type { CompletionSource } from "../completion/source.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { Node } from "./nodes.ts";

// DiagnosticSeverity values in the VS Code API.
const error: DiagnosticSeverity.Error = 0;
const warning: DiagnosticSeverity.Warning = 1;
const limit = 50;

export function problemGroup(
  doc: TextDocument,
  source: CompletionSource,
  diagnostics: readonly Diagnostic[],
): Node | undefined {
  const end = source.start + source.text.length;
  const rows = new Map<string, Node>();
  for (const issue of diagnostics) {
    // Validation of a managed draft attributes server errors to Home Assistant.
    if (
      issue.source !== "Spook" &&
      issue.source !== "Spook templates" &&
      !(issue.source === "Home Assistant" && doc.uri.scheme === "spook")
    )
      continue;
    if (issue.severity !== error && issue.severity !== warning) continue;
    // Unlike the YAML outline, diagnostics already use document coordinates.
    const start = doc.offsetAt(issue.range.start);
    const stop = doc.offsetAt(issue.range.end);
    if (start < source.start || stop > end) continue;
    const label = display(issue.message, 160);
    if (!label) continue;
    const identity = JSON.stringify([start, stop, label]);
    // Two checks can report the same finding. Keep the higher severity.
    if (rows.has(identity) && issue.severity === warning) continue;
    rows.set(identity, {
      id: `problems/${start}/${stop}`,
      label,
      description: t("Line {0}", issue.range.start.line + 1),
      icon: issue.severity === error ? "error" : "warning",
      target: { start, end: stop },
      children: [],
    });
  }
  if (!rows.size) return;
  const children = [...rows.values()]
    .sort((a, b) =>
      a.icon !== b.icon
        ? a.icon === "error"
          ? -1
          : 1
        : a.target!.start - b.target!.start ||
          a.target!.end - b.target!.end ||
          compareText(a.label, b.label),
    )
    .slice(0, limit);
  const counts = new Map<string, number>();
  for (const child of children) {
    const index = counts.get(child.id) ?? 0;
    counts.set(child.id, index + 1);
    child.id += "/" + index;
  }
  return {
    id: "problems",
    label: t("Problems"),
    icon: "issues",
    description:
      rows.size > limit ? t("{0} of {1}", limit, rows.size) : String(rows.size),
    children,
  };
}
