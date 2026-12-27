import {
  EventEmitter,
  type TextDocument,
  type TextEditor,
  Uri,
  window,
  workspace,
} from "vscode";

import { t } from "../../i18n.ts";
import type { Recording, Snapshot } from "./recording.ts";
import { preciseClock } from "./trace-data.ts";

export const traceScheme = "spook-trace";

const isSameRun = (one: Recording, other: Recording) =>
  one.source.toString() === other.source.toString() &&
  one.home === other.home &&
  one.domain === other.domain &&
  one.key === other.key &&
  one.id === other.id &&
  one.run.id === other.run.id &&
  one.text === other.text;

// The recorded runs that are open, each in a document of its own. Opening one
// again gives the same document a newer snapshot.
export class TraceDocuments {
  // By the URI of their document.
  readonly snapshots = new Map<string, Snapshot>();
  // Tells that an open document has another snapshot.
  readonly changed = new EventEmitter<void>();
  private generation = 0;
  // The generation each document is opening for. A later request wins.
  private readonly opening = new Map<string, number>();

  of(doc: TextDocument) {
    return this.snapshots.get(doc.uri.toString());
  }

  closed(doc: TextDocument) {
    const key = doc.uri.toString();
    this.snapshots.delete(key);
    this.opening.delete(key);
  }

  // Shows it, unless another request for the same document came after it.
  async open(
    recording: Recording,
    index: number,
    show: (editor: TextEditor, snapshot: Snapshot) => void,
  ) {
    const previous = this.find(recording);
    const uri = previous?.uri ?? uriFor(recording);
    const key = uri.toString();
    const generation = ++this.generation;
    const snapshot: Snapshot = { ...recording, generation, index };
    const isLatest = () => this.opening.get(key) === generation;

    this.opening.set(key, generation);
    // Only new documents need content during open. Keep the existing
    // snapshot live until a refresh has successfully revealed its editor.
    if (!previous) this.snapshots.set(key, snapshot);
    try {
      const doc = await workspace.openTextDocument(uri);
      if (!isLatest()) return;
      const editor = await window.showTextDocument(doc, { preview: false });
      if (!isLatest()) return;
      this.snapshots.set(key, snapshot);
      if (previous) this.changed.fire();
      show(editor, snapshot);
    } catch (error) {
      if (!previous && this.snapshots.get(key) === snapshot)
        this.snapshots.delete(key);
      throw error;
    } finally {
      if (isLatest()) this.opening.delete(key);
    }
  }

  private find(recording: Recording) {
    return workspace.textDocuments.find((doc) => {
      const open = this.of(doc);
      return open && isSameRun(open, recording);
    });
  }
}

function uriFor({ source, clock, run }: Recording) {
  const stamp = preciseClock(clock).format(run.start);
  return Uri.from({
    scheme: traceScheme,
    authority: crypto.randomUUID(),
    path: source.path.replace(
      /\.yaml$/,
      " · " + t("Run") + " " + stamp + ".yaml",
    ),
  });
}
