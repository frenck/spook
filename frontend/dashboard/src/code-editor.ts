/**
 * Spook in Home Assistant's own code editor, the part every page pays for.
 *
 * Home Assistant offers no hook for this. So: follow the updates of its code
 * editor element, and on the first editor that has a CodeMirror view, load
 * the rest in a chunk of its own. A page without a code editor never loads
 * it.
 *
 * Anything missing on the way, and the editor stays Home Assistant's own,
 * without a word in the console: the page is not ours.
 */
import { afterUpdate } from "./after-update";

/** What this file reads of an editor. The chunk reads more. */
export interface CodeEditorElement extends HTMLElement {
  codemirror?: unknown;
}

export function watchCodeEditors(): void {
  afterUpdate<CodeEditorElement>("ha-code-editor", (editor) => {
    // The browser loads the chunk once, and hands the same module to
    // every `import()` after that. The chunk catches its own errors.
    if (editor.codemirror) {
      import("./code-editor/enrich").then(
        (module) => module.enrich(editor),
        () => {},
      );
    }
  });
}
