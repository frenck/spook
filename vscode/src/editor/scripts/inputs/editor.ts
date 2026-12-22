import {
  CodeAction,
  CodeActionKind,
  CodeActionTriggerKind,
  commands,
  Disposable,
  languages,
  Range,
  window,
  WorkspaceEdit,
  type Position,
  type TextDocument,
} from "vscode";
import { countText, t } from "../../../i18n.ts";
import { yamlSelector, type ResolveSource } from "../../completion/source.ts";
import { checkSectionEdit } from "../../configuration/sections.ts";
import {
  fixedValue,
  missingInput,
  namedValue,
  suggestedName,
  validName,
  type Section,
} from "./plan.ts";

const nameCommand = "spook.nameValue";

// Turn a fixed value into something with a name: an input of the script, or a
// variable.
export function registerScriptInputs(resolve: ResolveSource) {
  async function read(doc: TextDocument, position: Position) {
    const cursor = doc.offsetAt(position);
    const source = await resolve(doc, cursor);
    if (!source?.current()) return;
    if (doc.uri.scheme !== "spook") {
      try {
        checkSectionEdit(doc, source);
      } catch {
        return;
      }
    }
    return { source, cursor: cursor - source.start };
  }

  function range(doc: TextDocument, base: number, start: number, end: number) {
    return new Range(doc.positionAt(base + start), doc.positionAt(base + end));
  }

  const extract = CodeActionKind.RefactorExtract;
  const fix = CodeActionKind.QuickFix;
  const provider = languages.registerCodeActionsProvider(
    yamlSelector,
    {
      async provideCodeActions(doc, { start }, { only, triggerKind }, token) {
        // The light bulb may point out a missing input. It would be on almost
        // every line for values that could have a name.
        const automatic = triggerKind === CodeActionTriggerKind.Automatic;
        const extracts = !automatic && (!only || only.contains(extract));
        const fixes = !only || only.contains(fix);
        if (!extracts && !fixes) return;
        const found = await read(doc, start);
        if (!found || token.isCancellationRequested) return;
        const { source, cursor } = found;

        const result: CodeAction[] = [];
        const missing = fixes && missingInput(source.text, source.kind, cursor);
        if (missing) {
          const action = new CodeAction(
            t("Add “{0}” as a script input", missing.name),
            fix,
          );
          action.edit = new WorkspaceEdit();
          for (const { start, end, text } of missing.edits)
            action.edit.replace(
              doc.uri,
              range(doc, source.start, start, end),
              text,
            );
          result.push(action);
        }

        if (extracts && fixedValue(source.text, source.kind, cursor)) {
          const offer = (title: string, section: Section) => {
            const action = new CodeAction(title, extract);
            action.command = {
              command: nameCommand,
              title,
              arguments: [doc, start, section],
            };
            result.push(action);
          };
          if (source.kind === "script")
            offer(t("Make this a script input…"), "fields");
          offer(t("Make this a variable…"), "variables");
        }
        return result;
      },
    },
    { providedCodeActionKinds: [extract, fix] },
  );

  const command = commands.registerCommand(
    nameCommand,
    async (doc?: TextDocument, position?: Position, section?: Section) => {
      const editor = window.activeTextEditor;
      if (!doc || !position || !section || editor?.document !== doc) return;
      const found = await read(doc, position);
      const value =
        found && fixedValue(found.source.text, found.source.kind, found.cursor);
      if (!value) return;

      const { version } = doc;
      const input = section === "fields";
      const name = await window.showInputBox({
        title: input ? t("New script input") : t("New variable"),
        prompt: countText(
          value.places.length,
          "This name replaces {1} in {0} place.",
          "This name replaces {1} in {0} places.",
          value.raw,
        ),
        value: suggestedName(value),
        validateInput(text) {
          if (!validName(text))
            return t("Use lowercase letters, digits and underscores.");
          if (value.taken.has(text)) return t("{0} exists already.", text);
        },
      });
      if (!name || !validName(name) || value.taken.has(name)) return;
      if (doc.version !== version || window.activeTextEditor !== editor) {
        void window.showInformationMessage(
          t("The text changed. Try it again."),
        );
        return;
      }

      const { source } = found;
      const edits = namedValue(source.text, value, section, name);
      const applied =
        edits &&
        (await editor.edit((builder) => {
          for (const { start, end, text } of edits)
            builder.replace(range(doc, source.start, start, end), text);
        }));
      if (!applied)
        void window.showInformationMessage(
          t("Could not add {0} here. Write it by hand.", name),
        );
    },
  );
  return Disposable.from(provider, command);
}
