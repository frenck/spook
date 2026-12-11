import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * The page around the panel's iframe, as far as the panel reaches into it:
 * its registry of elements, its card helpers, its document and its class
 * of shadow roots.
 */
const fakeMain = ({
  defined = false,
  loads = true,
  hangs,
}: {
  defined?: boolean;
  loads?: boolean;
  hangs?: "helpers" | "config";
} = {}) => {
  // A step of Home Assistant's that never finishes.
  const never = () => new Promise<never>(() => {});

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
        if (hangs === "config") {
          await never();
        }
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
    loadCardHelpers: vi.fn(async () => {
      if (hangs === "helpers") {
        await never();
      }
      return { createCardElement };
    }),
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
    // Its own kind of event, to tell from the panel's.
    Event: class MainEvent extends Event {},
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
  Object.defineProperty(window, "frameElement", {
    configurable: true,
    value: null,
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

  it.each(["helpers", "config"] as const)(
    "gives up when Home Assistant's %s never finish loading",
    async (hangs) => {
      vi.useFakeTimers();
      fakeMain({ hangs });
      const { loadCodeEditor } = await load();

      const loaded = loadCodeEditor();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await loaded).toBe(false);
    },
  );

  it("hands over the custom properties of Home Assistant's page", async () => {
    fakeMain({ defined: true });
    const { pageVariables } = await load();

    expect(pageVariables()).toEqual({
      "--primary-color": "#03a9f4",
      "--code-editor-gutter-color": "#eee",
    });
  });

  it("lets refused styles in as twins, only in the panel, once", async () => {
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

    type Root = InstanceType<typeof ShadowRoot> & {
      adoptedStyleSheets: unknown[];
    };
    const root = () => new ShadowRoot() as Root;
    const rules = (sheets: unknown[]) =>
      sheets.map((sheet) =>
        Array.from((sheet as CSSStyleSheet).cssRules).map(
          (rule) => rule.cssText,
        ),
      );

    // A sheet of Home Assistant's page, and one of the panel's own.
    const red = {
      foreign: true,
      cssRules: [{ cssText: ":host { color: red; }" }],
    };
    const blue = {
      foreign: true,
      cssRules: [{ cssText: ":host { color: blue; }" }],
    };
    const own = new CSSStyleSheet();

    // What the browser takes is set as always.
    const inPanel = root();
    inPanel.adoptedStyleSheets = [own];
    expect(inPanel.sheets).toEqual([own]);

    // What it refuses goes in as a twin, in its place in the list.
    inPanel.adoptedStyleSheets = [red, own, blue];
    expect(inPanel.sheets).toHaveLength(3);
    expect(inPanel.sheets[1]).toBe(own);
    expect(rules(inPanel.sheets)).toEqual([
      [":host { color: red; }"],
      [],
      [":host { color: blue; }"],
    ]);

    // One twin per sheet: every root of the panel shares it.
    const [twin] = inPanel.sheets;
    const another = root();
    another.adoptedStyleSheets = [red];
    expect(another.sheets).toHaveLength(1);
    expect(another.sheets[0]).toBe(twin);

    // CodeMirror adds its sheet to the list it reads back: the twins stay,
    // and so do the editor's own styles, like the room for its toolbar.
    another.adoptedStyleSheets = [own, ...another.adoptedStyleSheets];
    expect(another.sheets).toHaveLength(2);
    expect(another.sheets[0]).toBe(own);
    expect(another.sheets[1]).toBe(twin);

    // Another list replaces the one before, twins and all.
    another.adoptedStyleSheets = [];
    expect(another.sheets).toEqual([]);

    // Anywhere else on Home Assistant's page, a refusal stays a refusal.
    const elsewhere = root();
    elsewhere.ownerDocument = document.implementation.createHTMLDocument();
    expect(() => {
      elsewhere.adoptedStyleSheets = [red];
    }).toThrow("NotAllowedError");
  });

  it("passes the context requests of the editor on to Home Assistant's page", async () => {
    const { main } = fakeMain({ defined: true });
    const { bridgeContexts } = await load();

    // The frame on Home Assistant's page, where its providers hear it.
    const frame = document.createElement("div");
    Object.defineProperty(window, "frameElement", {
      configurable: true,
      value: frame,
    });
    type Forwarded = Event & {
      context: unknown;
      contextTarget: unknown;
      subscribe: unknown;
      callback: (value: unknown, unsubscribe?: () => void) => void;
    };
    const provided: Forwarded[] = [];
    frame.addEventListener("context-request", (event) =>
      provided.push(event as Forwarded),
    );
    const inPanel = vi.fn();
    document.body.addEventListener("context-request", inPanel);

    const editor = document.body.appendChild(document.createElement("div"));
    const inside = editor
      .attachShadow({ mode: "open" })
      .appendChild(document.createElement("span"));
    const request = (from: Element, fields: Record<string, unknown>) =>
      from.dispatchEvent(
        Object.assign(
          new Event("context-request", { bubbles: true, composed: true }),
          fields,
        ),
      );
    const callback = vi.fn();

    const unbridge = bridgeContexts(editor);
    // Like `@lit/context` asks: the one that asks is where it comes from.
    request(editor, { context: "states", callback, subscribe: true });
    // One that names who asked, like a provider asking again, keeps it.
    request(inside, { context: "config", callback, contextTarget: inside });
    request(inside, { context: "labels", callback });

    expect(
      provided.map(({ context, contextTarget, subscribe }, index) => ({
        main: provided[index] instanceof main.Event,
        context,
        contextTarget,
        subscribe,
      })),
    ).toEqual([
      { main: true, context: "states", contextTarget: editor, subscribe: true },
      {
        main: true,
        context: "config",
        contextTarget: inside,
        subscribe: undefined,
      },
      {
        main: true,
        context: "labels",
        contextTarget: inside,
        subscribe: undefined,
      },
    ]);
    expect(inPanel).not.toHaveBeenCalled();

    // What Home Assistant hands over reaches the editor as it is.
    const unsubscribe = vi.fn();
    provided[0].callback({ "light.kitchen": {} }, unsubscribe);
    expect(callback).toHaveBeenCalledWith({ "light.kitchen": {} }, unsubscribe);

    // A provider asking again hands back what it has: not wrapped twice.
    request(editor, {
      context: "states",
      callback: provided[0].callback,
      contextTarget: editor,
      subscribe: true,
    });
    expect(provided[3].callback).toBe(provided[0].callback);

    // Done: the subscription ends, and nothing is passed on any more.
    unbridge();
    expect(unsubscribe).toHaveBeenCalledOnce();
    request(editor, { context: "states", callback, subscribe: true });
    expect(provided).toHaveLength(4);
    document.body.removeEventListener("context-request", inPanel);
  });

  it("passes nothing on outside Home Assistant", async () => {
    const { bridgeContexts } = await load();
    const editor = document.createElement("div");
    expect(() => bridgeContexts(editor)()).not.toThrow();
  });
});
