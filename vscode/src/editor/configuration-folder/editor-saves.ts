import { type TextDocument, workspace } from "vscode";

import { editorText } from "../workspace/editor-text.ts";
import { digest } from "./protocol.ts";

// How long VS Code can take between saying that it saves and the write.
const within = 30_000;

const isUtf8 = (encoding: string) => encoding.startsWith("utf8");
const utf8 = (text: string) => new TextEncoder().encode(editorText(text));

// What an editor makes of UTF-8: without the mark, and with one line ending.
export const editorBytes = (bytes: Uint8Array) =>
  utf8(new TextDecoder().decode(bytes));

// The hash of what a save makes of the text in an editor. Not every encoding has
// room for every letter. UTF-8 has, and only its line endings and its mark can
// differ, so those stay out of it.
export async function savedAs(doc: TextDocument) {
  const text = doc.getText();
  const { encoding } = doc;
  if (isUtf8(encoding)) return digest(utf8(text));
  try {
    return await digest(await workspace.encode(text, { encoding }));
  } catch {
    // VS Code cannot save this either.
    return;
  }
}

// Whether this document shows what is in these bytes.
export async function shows(
  doc: TextDocument,
  bytes: Uint8Array,
  encoding: string,
) {
  const text = isUtf8(encoding)
    ? new TextDecoder().decode(bytes)
    : await workspace.decode(bytes, { encoding });
  return editorText(doc.getText()) === editorText(text);
}

// Tells a save of an editor from any other write to its file. VS Code hands
// over both the same way: only the text says that it came from the editor.
export function editorSaves() {
  // What an editor showed from when VS Code said that it saves. The person can
  // be typing again before the write is here. Hashes, never the text.
  type Texts = Promise<string | undefined>[];
  const started = new Map<
    string,
    { until: number; texts: Texts; automatic: boolean }
  >();

  return {
    begins(path: string, doc: TextDocument, automatic: boolean) {
      started.set(path, {
        automatic,
        until: Date.now() + within,
        texts: [savedAs(doc)],
      });
    },

    changed(path: string, doc: TextDocument) {
      const save = started.get(path);
      if (!save) return;
      if (Date.now() > save.until) started.delete(path);
      else save.texts.push(savedAs(doc));
    },

    over: (path: string) => void started.delete(path),

    // Which save this write is of, if any.
    async wrote(path: string, doc: TextDocument, bytes: Uint8Array) {
      const save = started.get(path);
      const saving = save && Date.now() <= save.until ? save.texts : [];
      // Also without a word before: Save without Formatting skips that.
      const texts = [...saving, savedAs(doc)];
      const arrived = await digest(
        isUtf8(doc.encoding) ? editorBytes(bytes) : bytes,
      );
      if (!(await Promise.all(texts)).includes(arrived)) return;
      started.delete(path);
      return { automatic: !!save?.automatic };
    },
  };
}
