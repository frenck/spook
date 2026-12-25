import {
  commands,
  EventEmitter,
  type ExtensionContext,
  type TextDocumentShowOptions,
  Uri,
  workspace,
} from "vscode";

// A handful of reviews at once is plenty. Older ones go first, so a long
// session of previews never piles up YAML in memory.
const maximumPreviews = 8;

export function registerPreviews(context: ExtensionContext, scheme: string) {
  const documents = new Map<string, string>();
  const changes = new EventEmitter<Uri>();
  const previews: Uri[][] = [];

  // Tell open editors their text is gone, so a cleared preview shows nothing
  // instead of a replacement that is no longer on offer.
  function forget(uris: Uri[]) {
    for (const uri of uris) {
      if (documents.delete(uri.toString())) changes.fire(uri);
    }
  }

  function clear() {
    for (const pair of previews.splice(0)) forget(pair);
  }

  context.subscriptions.push(
    changes,
    workspace.registerTextDocumentContentProvider(scheme, {
      onDidChange: changes.event,
      provideTextDocumentContent(uri) {
        return documents.get(uri.toString()) ?? "";
      },
    }),
    workspace.onDidCloseTextDocument((document) => {
      documents.delete(document.uri.toString());
    }),
    { dispose: clear },
  );

  // The id is random and the path generic: neither the title nor the YAML
  // ends up in the address, which shows in tabs, history and logs.
  function snapshot(id: string, side: string, text: string) {
    const uri = Uri.from({ scheme, authority: id, path: `/${side}.yaml` });
    documents.set(uri.toString(), text);
    return uri;
  }

  async function open(
    title: string,
    before: string,
    after: string,
    options: TextDocumentShowOptions,
  ) {
    const id = crypto.randomUUID();
    const pair = [snapshot(id, "before", before), snapshot(id, "after", after)];
    previews.push(pair);
    if (previews.length > maximumPreviews) {
      const [oldest] = previews.splice(0, 1);
      forget(oldest);
    }

    try {
      await commands.executeCommand("vscode.diff", ...pair, title, options);
      return pair;
    } catch (error) {
      const index = previews.indexOf(pair);
      if (index >= 0) previews.splice(index, 1);
      forget(pair);
      throw error;
    }
  }

  async function show(title: string, before: string, after: string) {
    // Pin the tab so a review survives a look at the file.
    await open(title, before, after, { preview: false });
  }

  return { show, open, clear };
}
