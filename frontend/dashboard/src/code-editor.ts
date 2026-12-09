/**
 * Spook in Home Assistant's own code editor, the part every page pays for.
 *
 * Home Assistant offers no hook for this. So: wait for its code editor
 * element, wrap its `update` (Lit's, public) once, and on the first editor
 * that has a CodeMirror view, load the rest in a chunk of its own. A page
 * without a code editor never loads it.
 *
 * Anything missing on the way, and the editor stays Home Assistant's own,
 * without a word in the console: the page is not ours.
 */

/** What this file reads of an editor. The chunk reads more. */
export interface CodeEditorElement extends HTMLElement {
  codemirror?: unknown;
  update(changedProperties: unknown): void;
}

type CodeEditorPrototype = CodeEditorElement & { spook?: boolean };

const TAG = "ha-code-editor";

export function watchCodeEditors(): void {
  // Older browsers resolve `whenDefined` without the class: it is asked for
  // once it is there.
  customElements.whenDefined(TAG).then(() => {
    const prototype: CodeEditorPrototype = customElements.get(TAG)!.prototype;
    const update = prototype.update;

    // A second copy of the bundle on the page finds the wrap of the first.
    // Not checked: whether `update` is there. Only Lit calls it, so on an
    // editor that is no Lit element the wrap is never called either.
    if (prototype.spook) {
      return;
    }
    prototype.spook = true;

    prototype.update = function (changedProperties) {
      update.call(this, changedProperties);

      // The browser loads the chunk once, and hands the same module to
      // every `import()` after that. The chunk catches its own errors.
      if (this.codemirror) {
        import("./code-editor/enrich").then(
          (module) => module.enrich(this),
          () => {},
        );
      }
    };
  });
}
