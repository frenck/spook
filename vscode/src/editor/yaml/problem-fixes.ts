import {
  workspace,
  type CancellationToken,
  type CodeAction,
  type CodeActionContext,
  type Diagnostic,
  type Range,
  type TextDocument,
  type WorkspaceEdit,
} from "vscode";

type Problems = {
  doc: TextDocument;
  diagnostics: Diagnostic[];
  // Whether the text is still the one the problems are about. Ask again after
  // every wait. It leaves out the token on purpose: an edit that is made when
  // somebody selects its fix comes with a token of its own.
  unchanged: () => boolean;
  token: CancellationToken;
};

type Waits<Value> = Value | undefined | Promise<Value | undefined>;

// The fixes for the problems with this code. What `read` knows about the
// document goes to `find`, unless the text changed in the meantime.
export function problemFixes<Known>(
  code: string,
  read: (doc: TextDocument) => Waits<Known>,
  find: (known: Known, problems: Problems) => Waits<CodeAction[]>,
) {
  return async (
    doc: TextDocument,
    _range: Range,
    context: CodeActionContext,
    token: CancellationToken,
  ) => {
    const diagnostics = context.diagnostics.filter(
      (item) =>
        item.source === "Spook" &&
        (typeof item.code === "object" ? item.code.value : item.code) === code,
    );
    const { version } = doc;
    const unchanged = () =>
      workspace.isTrusted && !doc.isClosed && version === doc.version;
    if (!diagnostics.length || !unchanged() || token.isCancellationRequested)
      return;

    const known = await read(doc);
    if (!known || !unchanged() || token.isCancellationRequested) return;
    return find(known, { doc, diagnostics, unchanged, token });
  };
}

// For a fix that is only worked out when somebody selects it. The text, or
// what Spook knows about it, can change while the menu is open.
export function editsWhenSelected() {
  const edits = new WeakMap<CodeAction, () => WorkspaceEdit | undefined>();
  return {
    set(action: CodeAction, edit: () => WorkspaceEdit | undefined) {
      edits.set(action, edit);
    },
    resolveCodeAction(action: CodeAction, token: CancellationToken) {
      action.edit = token.isCancellationRequested
        ? undefined
        : edits.get(action)?.();
      return action;
    },
  };
}
