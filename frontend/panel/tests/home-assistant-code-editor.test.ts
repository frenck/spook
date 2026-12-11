import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * The page around the panel's iframe, as far as the panel reaches into it:
 * its registry of elements, its card helpers, its document and its class
 * of shadow roots.
 */
const fakeMain = ({
  defined = false,
  loads = true,
}: { defined?: boolean; loads?: boolean } = {}) => {
  const registry = new Map<string, unknown>();
  const waiting = new Map<string, (value: unknown) => void>();
  const define = (tag: string, value: unknown) => {
    registry.set(tag, value);
    waiting.get(tag)?.(value);
  };
  if (defined) {
    define("ha-code-editor", class {});
  }

  // A browser refuses a stylesheet of another document: this one refuses
  // every sheet marked so.
  class ShadowRoot {
    sheets: unknown[] = [];
    ownerDocument = document;
    appended: HTMLElement[] = [];
    append(element: HTMLElement) {
      this.appended.push(element);
    }
  }
  Object.defineProperty(ShadowRoot.prototype, "adoptedStyleSheets", {
    configurable: true,
    get(this: ShadowRoot) {
      return this.sheets;
    },
    set(this: ShadowRoot, sheets: { foreign?: boolean }[]) {
      if (sheets.some((sheet) => sheet.foreign)) {
        throw new Error("NotAllowedError");
      }
      this.sheets = sheets;
    },
  });

  const createCardElement = vi.fn(() => {
    define("hui-conditional-card", {
      getConfigElement: async () => {
        if (loads) {
          define("ha-code-editor", class {});
        }
      },
    });
    return document.createElement("div");
  });

  const main = {
    customElements: {
      get: (tag: string) => registry.get(tag),
      whenDefined: (tag: string) =>
        registry.has(tag)
          ? Promise.resolve(registry.get(tag))
          : new Promise((resolve) => waiting.set(tag, resolve)),
    },
    loadCardHelpers: vi.fn(async () => ({ createCardElement })),
    document: {
      createElement: (tag: string) => document.createElement(tag),
      documentElement: document.documentElement,
    },
    getComputedStyle: () =>
      Object.assign(
        ["--primary-color", "color", "--code-editor-gutter-color"],
        {
          getPropertyValue: (name: string) =>
            ({
              "--primary-color": "#03a9f4",
              "--code-editor-gutter-color": "#eee",
            })[name] ?? "",
        },
      ),
    ShadowRoot,
  };
  Object.defineProperty(window, "parent", {
    configurable: true,
    value: main,
  });
  return { main, createCardElement, ShadowRoot };
};

const load = async () => {
  vi.resetModules();
  return import("../src/home-assistant-code-editor");
};

afterEach(() => {
  Object.defineProperty(window, "parent", {
    configurable: true,
    value: window,
  });
  vi.useRealTimers();
});

describe("Home Assistant's code editor in the panel", () => {
  it("is not there outside Home Assistant", async () => {
    const { loadCodeEditor, createCodeEditor, pageVariables } = await load();

    expect(await loadCodeEditor()).toBe(false);
    expect(createCodeEditor()).toBeUndefined();
    expect(pageVariables()).toEqual({});
  });

  it("takes the one Home Assistant has, without loading anything", async () => {
    const { main } = fakeMain({ defined: true });
    const { loadCodeEditor, createCodeEditor } = await load();

    expect(await loadCodeEditor()).toBe(true);
    expect(main.loadCardHelpers).not.toHaveBeenCalled();
    expect(createCodeEditor()?.localName).toBe("ha-code-editor");
  });

  it("has Home Assistant load it through the editor of a conditional card", async () => {
    const { createCardElement } = fakeMain();
    const { loadCodeEditor } = await load();

    expect(await loadCodeEditor()).toBe(true);
    expect(createCardElement).toHaveBeenCalledWith(
      expect.objectContaining({ type: "conditional" }),
    );
  });

  it("gives up when Home Assistant has none to load", async () => {
    vi.useFakeTimers();
    fakeMain({ loads: false });
    const { loadCodeEditor } = await load();

    const loaded = loadCodeEditor();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await loaded).toBe(false);
  });

  it("hands over the custom properties of Home Assistant's page", async () => {
    fakeMain({ defined: true });
    const { pageVariables } = await load();

    expect(pageVariables()).toEqual({
      "--primary-color": "#03a9f4",
      "--code-editor-gutter-color": "#eee",
    });
  });

  it("lets refused styles in as elements, only in the panel, once", async () => {
    const { ShadowRoot } = fakeMain({ defined: true });
    const { createCodeEditor } = await load();
    const setter = () =>
      Object.getOwnPropertyDescriptor(
        ShadowRoot.prototype,
        "adoptedStyleSheets",
      )?.set;
    createCodeEditor();
    const wrapped = setter();
    createCodeEditor();
    expect(setter()).toBe(wrapped);

    const sheet = {
      foreign: true,
      cssRules: [{ cssText: ":host { color: red; }" }],
    };
    const inPanel = new ShadowRoot();
    (inPanel as unknown as { adoptedStyleSheets: unknown }).adoptedStyleSheets =
      [sheet];
    expect(inPanel.appended.map((style) => style.textContent)).toEqual([
      ":host { color: red; }",
    ]);

    // What the browser takes is set as always.
    const allowed = { cssRules: [] };
    (inPanel as unknown as { adoptedStyleSheets: unknown }).adoptedStyleSheets =
      [allowed];
    expect(inPanel.sheets).toEqual([allowed]);

    // Anywhere else on Home Assistant's page, a refusal stays a refusal.
    const elsewhere = new ShadowRoot();
    elsewhere.ownerDocument = document.implementation.createHTMLDocument();
    expect(() => {
      (
        elsewhere as unknown as { adoptedStyleSheets: unknown }
      ).adoptedStyleSheets = [sheet];
    }).toThrow("NotAllowedError");
  });
});
