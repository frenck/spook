import {
  commands,
  CompletionItem,
  CompletionItemKind,
  type ExtensionContext,
  languages,
  Range,
  SnippetString,
  type TextDocument,
  window,
} from "vscode";

import { t } from "../../i18n.ts";
import { configurationYaml } from "../configuration/sections.ts";
import type { EntityFile } from "./entity-id.ts";
import { generateId } from "./generate-id.ts";
import { emptyRecipePosition, recipePosition } from "./recipes.ts";

type DocumentKind = (
  doc: TextDocument,
  forId?: boolean,
) => Promise<
  | {
      type: "automation" | "script" | "package";
      single: boolean;
      file?: EntityFile;
    }
  | undefined
>;

export function registerRecipes(context: ExtensionContext, kind: DocumentKind) {
  async function insert(action: "id" | "snippet") {
    const editor = window.activeTextEditor;
    if (!editor) return;
    const { document: doc, selection } = editor;
    if (editor.selections.length !== 1 || !selection.isEmpty) {
      void window.showInformationMessage(
        t("Place a single cursor where you want to insert."),
      );
      return;
    }
    const version = doc.version;
    const current = () =>
      window.activeTextEditor === editor &&
      !doc.isClosed &&
      doc.version === version &&
      editor.selection.isEqual(selection) &&
      editor.selections.length === 1;
    const scope = await kind(doc, action === "id");
    if (!current()) return;
    if (!scope) {
      void window.showInformationMessage(
        action === "id"
          ? t("Open an automation, script, scene or template entity first.")
          : t("Open an automation or script first."),
      );
      return;
    }
    const offset = doc.offsetAt(selection.active);
    const text = doc.getText();
    if (action === "id") {
      const target = generateId(
        text,
        offset,
        scope.type,
        doc.uri.scheme === "spook",
        undefined,
        scope.file,
      );
      if (!target) {
        void window.showInformationMessage(
          t(
            "Place the cursor on an empty ID, a trigger, an automation alias, or the name of a YAML scene or template entity.",
          ),
        );
        return;
      }
      if (
        !(await editor.edit((edit) =>
          edit.insert(doc.positionAt(target.offset), target.text),
        ))
      )
        void window.showWarningMessage(
          t("The editor could not insert the ID."),
        );
      return;
    }
    const empty = emptyRecipePosition(text, offset, scope.type);
    const position =
      empty ?? recipePosition(text, offset, scope.type, scope.single);
    if (
      !position ||
      (!empty && !/^-? *$/.test(text.slice(position.start, offset)))
    ) {
      void window.showInformationMessage(
        t(
          "Place the cursor on an empty list such as actions: [] or a blank line for a new item.",
        ),
      );
      return;
    }
    const recipe = await window.showQuickPick(
      position.recipes.map((recipe) => ({ ...recipe, label: t(recipe.label) })),
      {
        title: t("Insert Home Assistant Snippet"),
      },
    );
    if (!recipe || !current()) return;
    const range = new Range(
      doc.positionAt(position.start),
      doc.positionAt(position.end),
    );
    if (!(await editor.insertSnippet(new SnippetString(recipe.snippet), range)))
      void window.showWarningMessage(
        t("The editor could not insert the snippet."),
      );
  }

  context.subscriptions.push(
    commands.registerCommand("spook.generateId", () => insert("id")),
    commands.registerCommand("spook.insertRecipe", () => insert("snippet")),
    languages.registerCompletionItemProvider(
      [{ scheme: "spook" }, { pattern: "**/*.{yaml,yml}" }],
      {
        async provideCompletionItems(doc, position, token) {
          const line = doc.lineAt(position).text;
          if (
            !/^ *(?:- +)?[a-zA-Z_]*$/.test(line) ||
            line.length !== position.character
          )
            return;
          const version = doc.version;
          const scope = await kind(doc);
          if (
            !scope ||
            doc.version !== version ||
            token.isCancellationRequested
          )
            return;
          const target = recipePosition(
            doc.getText(),
            doc.offsetAt(position),
            scope.type,
            scope.single,
            // A file is parsed for the other suggestions too. A draft holds one
            // item, so there is nothing to leave out.
            scope.single ? undefined : configurationYaml(doc),
          );
          if (!target) return;
          return target.recipes.map((recipe) => {
            const item = new CompletionItem(
              t(recipe.label),
              CompletionItemKind.Snippet,
            );
            item.range = new Range(doc.positionAt(target.start), position);
            item.filterText =
              (line.includes("-") ? "- " : "") +
              t(recipe.label) +
              " " +
              recipe.label;
            item.detail = t("Home Assistant snippet");
            item.insertText = new SnippetString(recipe.snippet);
            return item;
          });
        },
      },
    ),
  );
}
