/**
 * SPIKE (December 2026): Spook in Home Assistant's own code editor.
 *
 * Home Assistant offers no hook for this. What it does: wait for the code
 * editor element to exist, wrap its `update` (Lit's, public) once, and on
 * the first editor that has a CodeMirror view, load the rest. Nothing of it
 * runs on a page without a code editor, and all of it lives in a chunk of
 * its own: this file is what every page pays for.
 *
 * Anything missing on the way, and the editor stays exactly Home
 * Assistant's own. No errors: the page is not ours.
 */

/** What this file reads of an editor. The chunk reads more. */
interface CodeEditorElement extends HTMLElement {
  codemirror?: unknown;
  update(changedProperties: unknown): void;
}

type Enrich = (editor: CodeEditorElement) => void;

export function watchCodeEditors(): void {
  customElements.whenDefined("ha-code-editor").then((editorClass) => {
    const prototype = editorClass.prototype as CodeEditorElement;
    const update = prototype.update;
    if (typeof update !== "function") {
      return;
    }

    let enrich: Promise<Enrich | undefined> | undefined;

    prototype.update = function (
      this: CodeEditorElement,
      changedProperties: unknown,
    ) {
      update.call(this, changedProperties);

      if (!this.codemirror) {
        return;
      }

      enrich ??= import("./code-editor/enrich").then(
        (module) => module.enrich,
        () => undefined,
      );
      // The chunk catches its own errors.
      void enrich.then((enrichEditor) => enrichEditor?.(this));
    };
  });
}
