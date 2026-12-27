import { Diagnostic, type DiagnosticSeverity, type TextDocument } from "vscode";

import { evidence } from "../validation/calm/calm-problems.ts";
import type { Problem } from "./diagnostics.ts";
import { rangeOf } from "./ranges.ts";
import { originalMessages } from "./syntax-problems.ts";

export function problemDiagnostic(
  doc: TextDocument,
  problem: Problem,
  severity: DiagnosticSeverity,
) {
  const item = new Diagnostic(rangeOf(doc, problem), problem.message, severity);
  item.source = "Spook";
  if (problem.code) item.code = problem.code;
  if (problem.original) originalMessages.set(item, problem.original);
  if (problem.evidence) evidence.set(item, problem.evidence);
  return item;
}
