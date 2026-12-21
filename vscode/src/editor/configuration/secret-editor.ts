import { t } from "../../i18n.ts";
import {
  CodeAction,
  CodeActionKind,
  commands,
  languages,
  CompletionItem,
  CompletionItemKind,
  Diagnostic,
  DiagnosticSeverity,
  Hover,
  MarkdownString,
  Range,
  window,
  workspace,
  type DocumentSelector,
  type TextDocument,
  type TextEditor,
  type ExtensionContext,
} from "vscode";
import {
  projectUri,
  type ConfigurationSource,
  type configurationProjects,
} from "./workspace.ts";
import { scalarText, type SecretRef } from "./tags.ts";
import { secretKeys } from "./secrets.ts";

function range(doc: TextDocument, ref: { start: number; end: number }) {
  return new Range(doc.positionAt(ref.start), doc.positionAt(ref.end));
}

const incomplete =
  "Could not check the secret key. A secrets file is unavailable or invalid.";
const missing = "Secret key not found in this directory or its parents.";

export async function secretDiagnostics(
  doc: TextDocument,
  source: ConfigurationSource,
) {
  if (!source.secretRefs.length) return [];
  const catalog = await source.secrets();
  if (!source.current()) return [];
  return source.secretRefs
    .filter((ref) => !catalog.keys.has(ref.name))
    .map((ref) => {
      const item = new Diagnostic(
        range(doc, ref),
        t(catalog.incomplete ? incomplete : missing),
        catalog.incomplete
          ? DiagnosticSeverity.Information
          : DiagnosticSeverity.Warning,
      );
      if (!catalog.incomplete && catalog.keys.size)
        item.code = "unknown-secret-key";
      return item;
    });
}

export async function secretSuggestions(
  doc: TextDocument,
  source: ConfigurationSource,
  ref: SecretRef,
) {
  const { keys } = await source.secrets();
  if (!source.current()) return [];
  const text = doc.getText();
  const prefix =
    ref.start === ref.end && !/\s/.test(text[ref.start - 1]) ? " " : "";
  return [...keys].map(([name, key]) => {
    const item = new CompletionItem(name, CompletionItemKind.Reference);
    item.detail = key.path;
    item.range = range(doc, ref);
    item.insertText = prefix + scalarText(name, text[ref.start]);
    item.filterText = item.insertText;
    return item;
  });
}

export async function secretHover(
  doc: TextDocument,
  source: ConfigurationSource,
  ref: SecretRef,
) {
  const catalog = await source.secrets();
  if (!source.current()) return;
  const key = catalog.keys.get(ref.name);
  const card = new MarkdownString("$(lock) **Secret key**\n\n", true);
  if (key) {
    card.appendText(key.path);
    card.appendMarkdown(
      "\n\n$(go-to-file) **Spook: Go to Secret Key** opens the file containing the value.",
    );
  } else card.appendText(t(catalog.incomplete ? incomplete : missing));
  return new Hover(card, range(doc, ref));
}

// A normal definition provider can show the target line on hover, including
// the value. Open the file only from the user's explicit command.
async function goToSecret(source: ConfigurationSource, ref: SecretRef) {
  const catalog = await source.secrets();
  if (!source.current()) return;
  const key = catalog.keys.get(ref.name);
  if (!key) {
    void window.showInformationMessage(
      t(catalog.incomplete ? incomplete : missing),
    );
    return;
  }
  try {
    const target = await workspace.openTextDocument(
      projectUri(source.folder, key.path),
    );
    if (!source.current()) return;
    const selection = secretKeys(target.getText())?.get(ref.name);
    if (!selection) {
      void window.showInformationMessage(
        t("The secret key changed. Try again."),
      );
      return;
    }
    await window.showTextDocument(target, {
      selection: range(target, selection),
      preview: false,
    });
  } catch {
    void window.showWarningMessage(t("Could not open the secrets file."));
  }
}

async function chooseSecret(
  editor: TextEditor,
  source: ConfigurationSource,
  ref: SecretRef,
) {
  const catalog = await source.secrets();
  if (!source.current()) return;
  if (!catalog.keys.size) {
    void window.showInformationMessage(
      catalog.incomplete
        ? t(incomplete)
        : t("No secret keys found in this configuration."),
    );
    return;
  }
  const picked = await window.showQuickPick(
    [...catalog.keys].map(([label, key]) => ({ label, description: key.path })),
    {
      title: t("Choose Secret Key"),
      matchOnDescription: true,
    },
  );
  if (!picked) return;
  if (!source.current() || window.activeTextEditor !== editor) {
    void window.showWarningMessage(
      t("The configuration changed. Choose a secret key again."),
    );
    return;
  }
  const doc = editor.document;
  const quote = doc.getText()[ref.start];
  if (
    !(await editor.edit((edit) =>
      edit.replace(range(doc, ref), scalarText(picked.label, quote)),
    ))
  )
    void window.showWarningMessage(t("Could not replace the secret key."));
}

export function registerSecretCommands(
  context: ExtensionContext,
  selector: DocumentSelector,
  projects: ReturnType<typeof configurationProjects>,
) {
  type Target = { uri: string; version: number; offset: number };
  async function run(action: "open" | "choose", target?: Target) {
    const editor = window.activeTextEditor;
    if (!editor) return;
    const { document, selection } = editor;
    if (
      target &&
      (target.uri !== document.uri.toString() ||
        target.version !== document.version)
    ) {
      void window.showInformationMessage(
        t("The editor changed. Choose a secret key again."),
      );
      return;
    }
    const position = target
      ? document.positionAt(target.offset)
      : selection.active;
    const source = await projects.get(document);
    const ref = source?.secretRefs.find((item) =>
      range(document, item).contains(position),
    );
    if (!source || !ref || editor !== window.activeTextEditor) {
      void window.showInformationMessage(
        t(
          "Place the cursor on a !secret key in a trusted Home Assistant configuration.",
        ),
      );
      return;
    }
    if (action === "choose") await chooseSecret(editor, source, ref);
    else await goToSecret(source, ref);
  }
  context.subscriptions.push(
    commands.registerCommand("spook.goToSecret", () => run("open")),
    commands.registerCommand("spook.chooseSecret", (target?: Target) =>
      run("choose", target),
    ),
    languages.registerCodeActionsProvider(
      selector,
      {
        provideCodeActions(doc, _range, request) {
          const issue = request.diagnostics.find(
            (d) => d.source === "Spook" && d.code === "unknown-secret-key",
          );
          if (!issue) return;
          const action = new CodeAction(
            t("Choose Secret Key") + "…",
            CodeActionKind.QuickFix,
          );
          action.diagnostics = [issue];
          action.command = {
            command: "spook.chooseSecret",
            title: action.title,
            arguments: [
              {
                uri: doc.uri.toString(),
                version: doc.version,
                offset: doc.offsetAt(issue.range.start),
              } satisfies Target,
            ],
          };
          return [action];
        },
      },
      { providedCodeActionKinds: [CodeActionKind.QuickFix] },
    ),
  );
}
