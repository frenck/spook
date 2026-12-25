import {
  type Disposable,
  EventEmitter,
  Uri,
  ViewColumn,
  window,
  workspace,
} from "vscode";

// What came out of a template or a macro, each in a tab next to the text it is
// about. VS Code asks for the text of such a tab by its address.
export class ResultTabs {
  private readonly scheme: string;
  private readonly texts = new Map<string, string>();
  private readonly changed = new EventEmitter<Uri>();
  private readonly registered: Disposable[];

  constructor(scheme: string) {
    this.scheme = scheme;
    this.registered = [
      this.changed,
      workspace.registerTextDocumentContentProvider(scheme, {
        onDidChange: this.changed.event,
        provideTextDocumentContent: (uri) =>
          this.texts.get(uri.toString()) ?? "",
      }),
      workspace.onDidCloseTextDocument(({ uri }) => {
        this.texts.delete(uri.toString());
      }),
    ];
  }

  async show(title: string, text: string) {
    const uri = Uri.from({
      scheme: this.scheme,
      authority: crypto.randomUUID(),
      path: "/" + title + ".txt",
    });
    const address = uri.toString();
    this.texts.set(address, text);
    try {
      await window.showTextDocument(uri, {
        viewColumn: ViewColumn.Beside,
        preview: true,
        preserveFocus: true,
      });
    } catch (error) {
      this.texts.delete(address);
      throw error;
    }
  }

  // Empties the tabs that are open, because what they show is of another home.
  clear() {
    const shown = [...this.texts.keys()];
    this.texts.clear();
    for (const address of shown) this.changed.fire(Uri.parse(address));
  }

  dispose() {
    for (const item of this.registered) item.dispose();
    this.texts.clear();
  }
}
