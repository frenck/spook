import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import type {
  FormattableEditor,
  ToolbarItem,
} from "../src/code-editor/format-button";

/*
 * The Format button, against an editor as far as it reaches into one: its
 * mode, its toolbar items, and the text and `dispatch` of its view.
 */

const PATH = "M0 0H24V24H0Z";
const LABEL = "component.spook.config_panel.code_editor.format.label";

const fakeEditor = ({
  mode = "jinja2",
  readOnly = false,
  text = "{{x}}",
  toolbarItems,
}: {
  mode?: string;
  readOnly?: boolean;
  text?: string;
  toolbarItems?: (ToolbarItem | string)[];
} = {}) => {
  const view = {
    state: { doc: { toString: () => text } },
    dispatch: vi.fn(),
    setText(next: string) {
      text = next;
    },
  };
  const editor: FormattableEditor = Object.assign(
    document.createElement("ha-code-editor"),
    { codemirror: view, mode, readOnly, toolbarItems },
  );
  return { editor, view };
};

type Hass = Pick<HomeAssistant, "callWS">;

// What Spook answers, from a `callWS` that records what it was asked.
const answer = (formatted: string, changed = true, before?: () => void) => {
  const callWS = vi.fn(async () => {
    before?.();
    return { formatted, changed };
  });
  return { callWS, hass: { callWS } as unknown as Hass };
};

const hass = answer("{{ x }}").hass;
const localize = async () => (key: string) => key;

const loadButton = async () => {
  vi.resetModules();
  return import("../src/code-editor/format-button");
};

const buttonOf = (editor: FormattableEditor) =>
  (editor.toolbarItems ?? []).find(
    (item): item is ToolbarItem =>
      typeof item !== "string" && item.id === "spook-format-template",
  );

beforeEach(() => {
  window.customIcons = {
    spook: { getIcon: vi.fn(async () => ({ path: PATH })) },
  };
});

afterEach(() => {
  delete window.customIcons;
});

describe("the Format button", () => {
  it("goes after the page's own items, with Spook's icon", async () => {
    const { keepFormatButton } = await loadButton();
    const pages = { id: "page", path: "M1 1", label: "Page" };
    const { editor } = fakeEditor({ toolbarItems: [pages] });

    await keepFormatButton(editor, true, hass, localize);

    expect(editor.toolbarItems?.[0]).toBe(pages);
    expect(buttonOf(editor)).toMatchObject({ path: PATH, label: LABEL });
    expect(window.customIcons?.spook?.getIcon).toHaveBeenCalledWith(
      "code-braces-format",
    );
  });

  it("is there once, however often it is asked for", async () => {
    const { keepFormatButton } = await loadButton();
    const { editor } = fakeEditor();

    await Promise.all([
      keepFormatButton(editor, true, hass, localize),
      keepFormatButton(editor, true, hass, localize),
    ]);
    await keepFormatButton(editor, true, hass, localize);

    expect(editor.toolbarItems).toHaveLength(1);
  });

  it("comes back when the page hands the editor new items", async () => {
    const { keepFormatButton } = await loadButton();
    const { editor } = fakeEditor();
    await keepFormatButton(editor, true, hass, localize);

    editor.toolbarItems = [{ id: "page", path: "M1 1", label: "Page" }];
    await keepFormatButton(editor, true, hass, localize);

    expect(editor.toolbarItems).toHaveLength(2);
    expect(buttonOf(editor)).toBeDefined();
  });

  it("goes when the user switches Spook off in the code editor", async () => {
    const { keepFormatButton } = await loadButton();
    const pages = { id: "page", path: "M1 1", label: "Page" };
    const { editor } = fakeEditor({ toolbarItems: [pages] });
    await keepFormatButton(editor, true, hass, localize);

    await keepFormatButton(editor, false, hass, localize);

    expect(editor.toolbarItems).toEqual([pages]);
  });

  it("stays off when switched off while its strings loaded", async () => {
    const { keepFormatButton } = await loadButton();
    const { editor } = fakeEditor();
    let loaded: (() => void) | undefined;
    const slowStrings = async () => {
      await new Promise<void>((resolve) => {
        loaded = resolve;
      });
      return localize();
    };

    const on = keepFormatButton(editor, true, hass, slowStrings);
    await vi.waitFor(() => expect(loaded).toBeDefined());
    await keepFormatButton(editor, false, hass, localize);
    loaded!();
    await on;

    expect(buttonOf(editor)).toBeUndefined();
  });

  it.each([
    ["YAML", { mode: "yaml" }],
    ["a read only template", { readOnly: true }],
  ])("is not on %s", async (_what, options) => {
    const { keepFormatButton } = await loadButton();
    const { editor } = fakeEditor(options);

    await keepFormatButton(editor, true, hass, localize);

    expect(buttonOf(editor)).toBeUndefined();
  });

  it("is not there without Spook's icon", async () => {
    delete window.customIcons;
    const { keepFormatButton } = await loadButton();
    const { editor } = fakeEditor();

    await expect(
      keepFormatButton(editor, true, hass, localize),
    ).rejects.toThrow();
    expect(buttonOf(editor)).toBeUndefined();
  });

  it("asks for its icon again after it did not load", async () => {
    const { keepFormatButton } = await loadButton();
    const { editor } = fakeEditor();
    const getIcon = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ path: PATH });
    window.customIcons = { spook: { getIcon } };

    await expect(
      keepFormatButton(editor, true, hass, localize),
    ).rejects.toThrow("offline");
    await keepFormatButton(editor, true, hass, localize);

    expect(getIcon).toHaveBeenCalledTimes(2);
    expect(buttonOf(editor)).toBeDefined();
  });

  it("formats the template when selected", async () => {
    const { keepFormatButton } = await loadButton();
    const { editor, view } = fakeEditor();
    const formatting = answer("{{ x }}");
    await keepFormatButton(editor, true, formatting.hass, localize);

    buttonOf(editor)!.action!(new Event("click"));
    await vi.waitFor(() => expect(view.dispatch).toHaveBeenCalled());

    expect(formatting.callWS).toHaveBeenCalledWith({
      type: "spook/template/format",
      template: "{{x}}",
    });
  });
});

describe("formatting the editor", () => {
  it("replaces only what changed, in one change", async () => {
    const { formatEditor } = await loadButton();
    const { editor, view } = fakeEditor({ text: "a {{x}} b" });

    await formatEditor(editor, answer("a {{ x }} b").hass);

    expect(view.dispatch).toHaveBeenCalledOnce();
    expect(view.dispatch).toHaveBeenCalledWith({
      changes: { from: 4, to: 5, insert: " x " },
      userEvent: "input.format",
    });
  });

  it("changes nothing when the formatter leaves the template alone", async () => {
    const { formatEditor } = await loadButton();
    const { editor, view } = fakeEditor({ text: "{{ x" });

    await formatEditor(editor, answer("{{ x", false).hass);

    expect(view.dispatch).not.toHaveBeenCalled();
  });

  it("changes nothing when the text changed while Spook was asked", async () => {
    const { formatEditor } = await loadButton();
    const { editor, view } = fakeEditor();
    const slow = answer("{{ x }}", true, () => view.setText("{{x}} typed on"));

    await formatEditor(editor, slow.hass);

    expect(view.dispatch).not.toHaveBeenCalled();
  });
  it("changes nothing when the editor turned read only while Spook was asked", async () => {
    const { formatEditor } = await loadButton();
    const { editor, view } = fakeEditor();
    const slow = answer("{{ x }}", true, () => {
      editor.readOnly = true;
    });

    await formatEditor(editor, slow.hass);

    expect(view.dispatch).not.toHaveBeenCalled();
  });
});

describe("the part that changed", () => {
  it.each([
    ["{{x}}", "{{ x }}", { from: 2, to: 3, insert: " x " }],
    ["abc", "abc", { from: 3, to: 3, insert: "" }],
    ["", "{{ x }}", { from: 0, to: 0, insert: "{{ x }}" }],
    ["aaa", "aa", { from: 2, to: 3, insert: "" }],
    ["{{x|y}}", "{{ x | y }}", { from: 2, to: 5, insert: " x | y " }],
  ])("from %j to %j", async (before, after, part) => {
    const { changedPart } = await loadButton();

    const found = changedPart(before, after);

    expect(found).toEqual(part);
    expect(
      before.slice(0, found.from) + found.insert + before.slice(found.to),
    ).toBe(after);
  });
});
