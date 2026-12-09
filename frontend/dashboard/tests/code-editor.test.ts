import { afterEach, describe, expect, it, vi } from "vitest";
import { watchCodeEditors } from "../src/code-editor";

const enrich = vi.hoisted(() => vi.fn());
vi.mock("../src/code-editor/enrich", () => ({ enrich }));

// What Home Assistant's code editor is to the hook: Lit's `update`, and a
// `codemirror` once it made its view.
const updates: unknown[] = [];

class FakeCodeEditor extends HTMLElement {
  codemirror?: object;

  update(changedProperties: unknown) {
    updates.push(changedProperties);
  }
}

const whenWatched = async () => {
  watchCodeEditors();
  if (!customElements.get("ha-code-editor")) {
    customElements.define("ha-code-editor", FakeCodeEditor);
  }
  await customElements.whenDefined("ha-code-editor");
  // The hook wraps after `whenDefined` resolves.
  await Promise.resolve();
};

afterEach(() => {
  enrich.mockClear();
  updates.length = 0;
});

describe("the code editor hook", () => {
  it("loads nothing for an editor without a CodeMirror view yet", async () => {
    await whenWatched();
    const editor = document.createElement("ha-code-editor") as FakeCodeEditor;

    editor.update("first");
    await vi.dynamicImportSettled();

    expect(updates).toEqual(["first"]);
    expect(enrich).not.toHaveBeenCalled();
  });

  it("hands an editor with a view to the chunk, after Home Assistant's update", async () => {
    await whenWatched();
    const editor = document.createElement("ha-code-editor") as FakeCodeEditor;
    editor.codemirror = {};

    editor.update("next");
    await vi.dynamicImportSettled();

    expect(updates).toEqual(["next"]);
    expect(enrich).toHaveBeenCalledWith(editor);
  });

  it("wraps once, however often the bundle is on the page", async () => {
    await whenWatched();
    await whenWatched();
    const editor = document.createElement("ha-code-editor") as FakeCodeEditor;
    editor.codemirror = {};

    editor.update("once");
    await vi.dynamicImportSettled();

    expect(updates).toEqual(["once"]);
    expect(enrich).toHaveBeenCalledTimes(1);
  });
});
