import {
  CodeAction,
  CodeActionKind,
  CodeActionTriggerKind,
  Disposable,
  languages,
  type TextDocument,
  WorkspaceEdit,
} from "vscode";

import { t } from "../../../i18n.ts";
import { rangeOf } from "../../yaml/ranges.ts";
import type { Edit } from "../../yaml/spans.ts";
import { fileFixes } from "../file-fixes.ts";
import type { ConfigurationFile } from "../file-providers.ts";
import { duplicateIds } from "./duplicates.ts";
import { automationsWithoutId } from "./missing.ts";
import { newId } from "./new-id.ts";
import { type IdPlace, idPlaces, ownPlace } from "./places.ts";
import { duplicateIdCode, missingIdCode } from "./problems.ts";
import { provenPlaces } from "./proof.ts";

function editOf(doc: TextDocument, edits: Edit[]) {
  const result = new WorkspaceEdit();
  for (const edit of edits)
    result.replace(doc.uri, rangeOf(doc, edit), edit.text);
  return result;
}

export function registerIdFixes(local: ConfigurationFile) {
  const { QuickFix, RefactorRewrite } = CodeActionKind;

  const missingFixes = fileFixes(
    local,
    missingIdCode,
    async (source, { doc, diagnostics, unchanged }) => {
      const missing = await automationsWithoutId(doc, source);
      if (!unchanged()) return;

      const starts = new Map<IdPlace, number>();
      for (const { owner, start } of missing) {
        const place = ownPlace(doc, owner, newId());
        if (place) starts.set(place, start);
      }
      const all = provenPlaces(doc, [...starts.keys()]);

      const actions = diagnostics.flatMap((problem) => {
        const at = doc.offsetAt(problem.range.start);
        const place = all.find((place) => starts.get(place) === at);
        if (!place) return [];
        const action = new CodeAction(t("Add a unique ID"), QuickFix);
        action.diagnostics = [problem];
        action.isPreferred = true;
        action.edit = editOf(doc, [place.edit]);
        return [action];
      });
      if (!actions.length || all.length < 2) return actions;

      const action = new CodeAction(
        t("Add a unique ID to all {0} automations without one", all.length),
        QuickFix,
      );
      action.diagnostics = diagnostics;
      action.edit = editOf(
        doc,
        all.map(({ edit }) => edit),
      );
      return [...actions, action];
    },
  );

  const duplicateFixes = fileFixes(
    local,
    duplicateIdCode,
    (source, { doc, diagnostics }) => {
      const area = source.data.area(source.path);
      return duplicateIds(doc, area, source.path).flatMap((duplicate) => {
        const range = rangeOf(doc, duplicate);
        const problem = diagnostics.find((item) => item.range.isEqual(range));
        if (!problem) return [];
        const [place] = idPlaces(doc, [duplicate], area, newId);
        if (!place) return [];
        const action = new CodeAction(t("Give this copy a new ID"), QuickFix);
        action.diagnostics = [problem];
        action.edit = editOf(doc, [place.edit]);
        return [action];
      });
    },
  );

  return Disposable.from(
    ...[missingFixes, duplicateFixes].map((provideCodeActions) =>
      languages.registerCodeActionsProvider(
        local.selector,
        { provideCodeActions },
        { providedCodeActionKinds: [QuickFix] },
      ),
    ),
    languages.registerCodeActionsProvider(
      local.selector,
      {
        async provideCodeActions(doc, { start }, context, token) {
          // Leaving out the ID of an entity is fine, so do not bring it up.
          if (context.triggerKind === CodeActionTriggerKind.Automatic) return;
          // The quick fix does the same.
          if (context.diagnostics.some(({ code }) => code === missingIdCode))
            return;
          const source = await local.source(doc);
          if (!source?.current() || token.isCancellationRequested) return;
          const offset = doc.offsetAt(start);
          const area = source.data.area(source.path);
          const [place] = idPlaces(
            doc,
            [{ start: offset, end: offset }],
            area,
            newId,
          );
          if (!place) return;
          const action = new CodeAction(t("Add a unique ID"), RefactorRewrite);
          action.edit = editOf(doc, [place.edit]);
          return [action];
        },
      },
      { providedCodeActionKinds: [RefactorRewrite] },
    ),
  );
}
