import {
  DiagnosticRelatedInformation,
  DiagnosticSeverity,
  Location,
  type TextDocument,
} from "vscode";

import { t } from "../../../i18n.ts";
import { problemDiagnostic } from "../../yaml/problem-diagnostic.ts";
import { rangeOf } from "../../yaml/ranges.ts";
import type { ConfigurationSource } from "../workspace.ts";
import { duplicateIds } from "./duplicates.ts";
import { automationsWithoutId } from "./missing.ts";

export const duplicateIdCode = "id.duplicate";
export const missingIdCode = "id.missing";

async function missingIdProblems(
  doc: TextDocument,
  source: ConfigurationSource,
) {
  const message = t(
    "This automation has no ID. Without one, it has no traces, and Home Assistant cannot keep the icon, area or labels you give it.",
  );
  const missing = await automationsWithoutId(doc, source);
  return missing.map(({ start, end }) =>
    problemDiagnostic(
      doc,
      { start, end, message, code: missingIdCode },
      DiagnosticSeverity.Warning,
    ),
  );
}

// Two items with one ID are mostly a copy and its original. Which one is which
// is for the person to say: a new ID costs the original its history.
function duplicateIdProblems(
  doc: TextDocument,
  { data, path }: ConfigurationSource,
) {
  return duplicateIds(doc, data.area(path), path).map(
    ({ start, end, first }) => {
      const message = t(
        "This ID is used above already, so Home Assistant leaves this one out. Give the copy a new ID. With a new ID, the original would lose its history.",
      );
      const problem = problemDiagnostic(
        doc,
        { start, end, message, code: duplicateIdCode },
        DiagnosticSeverity.Warning,
      );
      problem.relatedInformation = [
        new DiagnosticRelatedInformation(
          new Location(doc.uri, rangeOf(doc, first)),
          t("The first one with this ID"),
        ),
      ];
      return problem;
    },
  );
}

export async function idProblems(
  doc: TextDocument,
  source: ConfigurationSource,
) {
  return [
    ...duplicateIdProblems(doc, source),
    ...(await missingIdProblems(doc, source)),
  ];
}
