import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolbarItem } from "../src/code-editor/format-button";
import type { ProblemsEditor } from "../src/code-editor/problems-button";

/*
 * The Problems button, against an editor as far as it reaches into one: its
 * toolbar items, its view, and the `lintKeymap` of its own CodeMirror.
 */

const PATH = "M0 0H24V24H0Z";
const LABEL = "component.spook.config_panel.code_editor.problems.label";

const fakeEditor = ({
  toolbarItems,
  keymap = true,
  hasToolbar,
}: {
  toolbarItems?: (ToolbarItem | string)[];
  keymap?: boolean;
  hasToolbar?: boolean;
} = {}) => {
  const view = { state: {} };
  const openLintPanel = vi.fn(() => true);
  const editor: ProblemsEditor = Object.assign(
    document.createElement("ha-code-editor"),
    {
      codemirror: view,
      toolbarItems,
      hasToolbar,
      _loadedCodeMirror: {
        lintKeymap: keymap
          ? [
              { key: "Mod-Shift-m", run: openLintPanel },
              { key: "F8", run: vi.fn() },
            ]
          : undefined,
      },
    },
  );
  return { editor, view, openLintPanel };
};

// The strings, with the count where the label has it.
const localize = async () => (key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${values.count}` : key;

const loadButton = async () => {
  vi.resetModules();
  return import("../src/code-editor/problems-button");
};

const buttonOf = (editor: ProblemsEditor) =>
  (editor.toolbarItems ?? []).find(
    (item): item is ToolbarItem =>
      typeof item !== "string" && item.id === "spook-problems",
  );

beforeEach(() => {
  window.customIcons = {
    spook: { getIcon: vi.fn(async () => ({ path: PATH })) },
  };
});

afterEach(() => {
  delete window.customIcons;
});

describe("the Problems button", () => {
  it("says how many problems there are, with Spook's icon", async () => {
    const { keepProblemsButton } = await loadButton();
    const { editor } = fakeEditor();

    await keepProblemsButton(editor, true, () => 3, localize);

    expect(buttonOf(editor)).toMatchObject({
      path: PATH,
      label: `${LABEL} 3`,
      tooltip: `${LABEL} 3`,
    });
    expect(window.customIcons?.spook?.getIcon).toHaveBeenCalledWith(
      "format-list-bulleted-alert",
    );
  });

  it("is not there without problems", async () => {
    const { keepProblemsButton } = await loadButton();
    const { editor } = fakeEditor();

    await keepProblemsButton(editor, true, () => 0, localize);

    expect(buttonOf(editor)).toBeUndefined();
    expect(window.customIcons?.spook?.getIcon).not.toHaveBeenCalled();
  });

  it("follows the count, in its own place", async () => {
    const { keepProblemsButton } = await loadButton();
    const page = { id: "page", path: "M1 1", label: "Page" };
    const { editor } = fakeEditor({ toolbarItems: [page] });
    let count = 1;
    await keepProblemsButton(editor, true, () => count, localize);
    editor.toolbarItems = [...editor.toolbarItems!, "divider"];

    count = 2;
    await keepProblemsButton(editor, true, () => count, localize);
    expect(editor.toolbarItems?.[1]).toBe(buttonOf(editor));
    expect(buttonOf(editor)?.label).toBe(`${LABEL} 2`);
    expect(editor.toolbarItems?.[2]).toBe("divider");

    count = 0;
    await keepProblemsButton(editor, true, () => count, localize);
    expect(editor.toolbarItems).toEqual([page, "divider"]);
  });

  it("leaves the toolbar alone when the count is what it says", async () => {
    const { keepProblemsButton } = await loadButton();
    const { editor } = fakeEditor();
    await keepProblemsButton(editor, true, () => 2, localize);
    const items = editor.toolbarItems;

    await keepProblemsButton(editor, true, () => 2, localize);

    expect(editor.toolbarItems).toBe(items);
  });

  it("counts again once its icon and strings are there", async () => {
    const { keepProblemsButton } = await loadButton();
    const { editor } = fakeEditor();
    let count = 1;
    const slowStrings = async () => {
      count = 4;
      return localize();
    };

    await keepProblemsButton(editor, true, () => count, slowStrings);

    expect(buttonOf(editor)?.label).toBe(`${LABEL} 4`);
  });

  it("stays off when switched off while its strings loaded", async () => {
    const { keepProblemsButton } = await loadButton();
    const { editor } = fakeEditor();
    let loaded: (() => void) | undefined;
    const slowStrings = async () => {
      await new Promise<void>((resolve) => {
        loaded = resolve;
      });
      return localize();
    };

    const on = keepProblemsButton(editor, true, () => 1, slowStrings);
    await vi.waitFor(() => expect(loaded).toBeDefined());
    await keepProblemsButton(editor, false, () => 1, localize);
    loaded!();
    await on;

    expect(buttonOf(editor)).toBeUndefined();
  });

  it("opens CodeMirror's lint panel when selected", async () => {
    const { keepProblemsButton } = await loadButton();
    const { editor, view, openLintPanel } = fakeEditor();
    await keepProblemsButton(editor, true, () => 1, localize);

    buttonOf(editor)!.action!(new Event("click"));

    expect(openLintPanel).toHaveBeenCalledWith(view);
  });

  it("goes when the user switches Spook off in the code editor", async () => {
    const { keepProblemsButton } = await loadButton();
    const page = { id: "page", path: "M1 1", label: "Page" };
    const { editor } = fakeEditor({ toolbarItems: [page] });
    await keepProblemsButton(editor, true, () => 1, localize);

    await keepProblemsButton(editor, false, () => 1, localize);

    expect(editor.toolbarItems).toEqual([page]);
  });

  it("sits next to the Format button, and the two keep each other", async () => {
    const { keepProblemsButton } = await loadButton();
    const { keepFormatButton } =
      await import("../src/code-editor/format-button");
    const { editor } = fakeEditor();
    Object.assign(editor, { mode: "jinja2" });
    const hass = { callWS: vi.fn() } as unknown as Parameters<
      typeof keepFormatButton
    >[2];

    await keepFormatButton(editor, true, hass, localize);
    await keepProblemsButton(editor, true, () => 1, localize);
    await keepProblemsButton(editor, true, () => 2, localize);
    await keepFormatButton(editor, true, hass, localize);

    expect(
      editor.toolbarItems?.map((item) =>
        typeof item === "string" ? item : item.id,
      ),
    ).toEqual(["spook-format-template", "spook-problems"]);
  });

  it.each([
    [
      "without the key Home Assistant binds the lint panel to",
      { keymap: false },
    ],
    ["on an editor without a toolbar", { hasToolbar: false }],
  ])("is not there %s", async (_what, options) => {
    const { keepProblemsButton } = await loadButton();
    const { editor } = fakeEditor(options);

    await keepProblemsButton(editor, true, () => 1, localize);

    expect(buttonOf(editor)).toBeUndefined();
  });

  it("is not there without Spook's icon", async () => {
    delete window.customIcons;
    const { keepProblemsButton } = await loadButton();
    const { editor } = fakeEditor();

    await expect(
      keepProblemsButton(editor, true, () => 1, localize),
    ).rejects.toThrow();
    expect(buttonOf(editor)).toBeUndefined();
  });

  it("asks for its icon again after it did not load", async () => {
    const { keepProblemsButton } = await loadButton();
    const { editor } = fakeEditor();
    const getIcon = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ path: PATH });
    window.customIcons = { spook: { getIcon } };

    await expect(
      keepProblemsButton(editor, true, () => 1, localize),
    ).rejects.toThrow("offline");
    await keepProblemsButton(editor, true, () => 1, localize);

    expect(getIcon).toHaveBeenCalledTimes(2);
    expect(buttonOf(editor)).toBeDefined();
  });
});

describe("the lint panel", () => {
  it("is opened by what Home Assistant binds to Mod-Shift-m", async () => {
    const { lintPanelOpener } = await loadButton();
    const { editor, openLintPanel } = fakeEditor();

    expect(lintPanelOpener(editor._loadedCodeMirror)).toBe(openLintPanel);
  });

  it.each([
    ["no CodeMirror", undefined],
    ["no keymap", {}],
    ["no binding", { lintKeymap: [{ key: "F8", run: () => true }] }],
    ["a binding without a command", { lintKeymap: [{ key: "Mod-Shift-m" }] }],
  ])("is not there with %s", async (_what, codemirror) => {
    const { lintPanelOpener } = await loadButton();

    expect(lintPanelOpener(codemirror)).toBeUndefined();
  });
});
