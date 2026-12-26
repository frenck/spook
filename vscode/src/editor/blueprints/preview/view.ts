import {
  EventEmitter,
  type ExtensionContext,
  Uri,
  ViewColumn,
  window,
  workspace,
} from "vscode";

const scheme = "spook-blueprint-preview";
const maximumPreviews = 8;

type Snapshot = { uri: Uri; text: string; current: () => boolean };

export function registerBlueprintView(context: ExtensionContext) {
  const snapshots = new Map<string, Snapshot>();
  const changes = new EventEmitter<Uri>();
  let disposed = false;

  function forget(uri: Uri) {
    if (snapshots.delete(uri.toString())) changes.fire(uri);
  }

  function clear() {
    for (const { uri } of snapshots.values()) forget(uri);
  }

  function refresh() {
    for (const { uri, current } of snapshots.values()) {
      if (!current()) forget(uri);
    }
  }

  context.subscriptions.push(
    {
      dispose() {
        disposed = true;
        clear();
      },
    },
    workspace.registerTextDocumentContentProvider(scheme, {
      onDidChange: changes.event,
      provideTextDocumentContent(uri) {
        const snapshot = snapshots.get(uri.toString());
        return snapshot?.current() ? snapshot.text : "";
      },
    }),
    changes,
    workspace.onDidChangeTextDocument(refresh),
    window.onDidChangeActiveTextEditor(refresh),
    workspace.onDidCloseTextDocument((document) => {
      snapshots.delete(document.uri.toString());
      refresh();
    }),
  );

  async function show(text: string, current: () => boolean) {
    if (disposed || !current()) return;
    const uri = Uri.from({
      scheme,
      authority: crypto.randomUUID(),
      path: "/Blueprint (Inspection only).yaml",
    });
    snapshots.set(uri.toString(), { uri, text, current });
    const [oldest] = snapshots.values();
    if (snapshots.size > maximumPreviews) forget(oldest.uri);

    try {
      await window.showTextDocument(uri, {
        viewColumn: ViewColumn.Beside,
        preview: true,
        preserveFocus: true,
      });
    } catch (error) {
      forget(uri);
      throw error;
    }

    // A clear while the editor was opening may have fired before it could
    // receive changes. Refresh the newly opened document in that case too.
    if (disposed) return;
    if (!snapshots.has(uri.toString())) changes.fire(uri);
    else if (!current()) forget(uri);
  }

  return { show, clear };
}
