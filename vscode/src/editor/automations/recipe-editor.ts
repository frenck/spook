import {
  commands,
  CompletionItem,
  CompletionItemKind,
  languages,
  Range,
  SnippetString,
  window,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import { idPosition, recipePosition } from "./recipes.ts";

type DocumentKind = (
  doc: TextDocument,
) => Promise<"automation" | "script" | "package" | undefined>;

export function registerRecipes(context: ExtensionContext, kind: DocumentKind) {
  async function insert(action: "id" | "snippet") {
    const editor = window.activeTextEditor;
    if (!editor) return;
    const { document: doc, selection } = editor;
    if (editor.selections.length !== 1 || !selection.isEmpty) {
      void window.showInformationMessage(
        "Place a single cursor where you want to insert.",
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
    const type = await kind(doc);
    if (!current()) return;
    if (!type) {
      void window.showInformationMessage("Open an automation or script first.");
      return;
    }
    const offset = doc.offsetAt(selection.active);
    const text = doc.getText();
    if (action === "id") {
      const target = idPosition(text, offset, type, doc.uri.scheme === "spook");
      if (!target) {
        void window.showInformationMessage(
          "Place the cursor on an empty trigger ID or file-based automation ID.",
        );
        return;
      }
      if (
        !(await editor.edit((edit) =>
          edit.insert(
            doc.positionAt(target.offset),
            target.prefix + crypto.randomUUID(),
          ),
        ))
      )
        void window.showWarningMessage("The editor could not insert the ID.");
      return;
    }
    const position = recipePosition(text, offset, type);
    if (!position || !/^-? *$/.test(text.slice(position.start, offset))) {
      void window.showInformationMessage(
        "Place the cursor on an empty list row under triggers, conditions or actions.",
      );
      return;
    }
    const recipe = await window.showQuickPick(position.recipes, {
      title: "Insert Home Assistant Snippet",
    });
    if (!recipe || !current()) return;
    const range = new Range(doc.positionAt(position.start), selection.active);
    if (!(await editor.insertSnippet(new SnippetString(recipe.snippet), range)))
      void window.showWarningMessage(
        "The editor could not insert the snippet.",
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
            !/^ *- +[a-zA-Z_]*$/.test(line) ||
            line.length !== position.character
          )
            return;
          const version = doc.version;
          const type = await kind(doc);
          if (!type || doc.version !== version || token.isCancellationRequested)
            return;
          const target = recipePosition(
            doc.getText(),
            doc.offsetAt(position),
            type,
          );
          if (!target) return;
          return target.recipes.map((recipe) => {
            const item = new CompletionItem(
              recipe.label,
              CompletionItemKind.Snippet,
            );
            item.range = new Range(doc.positionAt(target.start), position);
            item.filterText = "- " + recipe.label;
            item.detail = "Home Assistant snippet";
            item.insertText = new SnippetString(recipe.snippet);
            return item;
          });
        },
      },
    ),
  );
}
