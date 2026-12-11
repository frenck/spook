/**
 * Home Assistant's own code editor, in the panel: the preview on the
 * Settings page, where Spook's help in the editor shows what each switch
 * does.
 *
 * The panel runs in an iframe of its own, and `ha-code-editor` is not
 * defined in there. So the editor is made by the page around it, the way
 * Home Assistant makes every editor, and Spook's dashboard bundle enriches
 * it like any other: it wraps the class, and the class is that page's.
 *
 * Two things stand in its way, both solved here:
 *
 * - Home Assistant loads its code editor only when a page needs one. When
 *   no page did yet, the editor of a conditional card loads it: that one
 *   imports Home Assistant's YAML editor, which imports the code editor.
 *   Through `loadCardHelpers`, the frontend's door for custom cards.
 * - A Lit element brings its styles as stylesheets of the page that made
 *   them, and the browser refuses those in another document: the editor
 *   would stay blank, and so would the icons Spook draws in it. For a
 *   shadow root inside the panel alone, what the browser refuses goes in
 *   as a twin: a stylesheet of the panel's own document, with the same
 *   rules. Everywhere else, Home Assistant's page works exactly as it did.
 *
 * The editor reads its colours from custom properties of the page around
 * it, which the iframe does not have: `pageVariables` hands those over.
 *
 * And it asks Home Assistant for its states, registries and translations
 * through Lit's context protocol: a `context-request` event that goes up
 * the page to whoever provides it. In the iframe, nobody does, and
 * Home Assistant never hears it: `bridgeContexts` passes each request on
 * from the frame, with the editor as the one that asked.
 */

/** What the panel sets on the editor. */
export interface CodeEditorElement extends HTMLElement {
  value: string;
  mode: string;
  hass?: unknown;
  autocompleteEntities?: boolean;
  autocompleteIcons?: boolean;
  disableFullscreen?: boolean;
}

type CardHelpers = {
  createCardElement: (config: Record<string, unknown>) => HTMLElement;
};

type HomeAssistantWindow = Window &
  typeof globalThis & {
    loadCardHelpers?: () => Promise<CardHelpers>;
    // The documents of the panel whose shadow roots take styles as
    // elements. On the page around the iframe, so a panel opened again
    // does not wrap the setter twice.
    spookPanelDocuments?: WeakSet<Document>;
  };

const TAG = "ha-code-editor";

// How long Home Assistant gets to load its code editor.
const LOAD_TIMEOUT_IN_MS = 10_000;

/** The page around the iframe, where Home Assistant runs. */
const homeAssistantWindow = (): HomeAssistantWindow | undefined => {
  try {
    const main = window.parent as HomeAssistantWindow;
    return main !== window && main.customElements ? main : undefined;
  } catch {
    // Another origin. Never in Home Assistant, which serves both.
    return undefined;
  }
};

/**
 * Whether Home Assistant's code editor can show in the panel, after
 * loading it when no page did yet. False outside Home Assistant, like in
 * `npm run dev` and the tests, and when Home Assistant has none to load.
 */
export async function loadCodeEditor(): Promise<boolean> {
  const main = homeAssistantWindow();
  if (!main) {
    return false;
  }
  if (main.customElements.get(TAG)) {
    return true;
  }

  try {
    // Every step bounded: a step of Home Assistant's that never finishes
    // means no preview, not a preview that never shows.
    const helpers = main.loadCardHelpers
      ? await withTimeout(main.loadCardHelpers())
      : undefined;
    helpers?.createCardElement({
      type: "conditional",
      conditions: [],
      card: { type: "markdown", content: "" },
    });
    const card = (await withTimeout(
      main.customElements.whenDefined("hui-conditional-card"),
    )) as { getConfigElement?: () => Promise<unknown> } | undefined;
    if (card?.getConfigElement) {
      await withTimeout(card.getConfigElement());
    }
    await withTimeout(main.customElements.whenDefined(TAG));
  } catch {
    // Anything of Home Assistant's not as expected: no editor.
  }
  return main.customElements.get(TAG) !== undefined;
}

/**
 * A new code editor, made by Home Assistant's page and ready to live in
 * the panel. Undefined when Home Assistant has none: see `loadCodeEditor`.
 */
export function createCodeEditor(): CodeEditorElement | undefined {
  const main = homeAssistantWindow();
  if (!main?.customElements.get(TAG)) {
    return undefined;
  }

  letStylesIn(main);
  return main.document.createElement(TAG) as CodeEditorElement;
}

// What `@lit/context` puts on a `context-request` event.
type ContextCallback = (value: unknown, unsubscribe?: () => void) => void;
interface ContextRequest extends Event {
  context: unknown;
  contextTarget?: Element;
  callback: ContextCallback;
  subscribe?: boolean;
}

/**
 * Passes the context requests of an editor in the panel on to Home
 * Assistant's page, from the frame the panel is in. The editor stays the
 * one that asked: Home Assistant's providers call it back, and keep doing
 * so for a subscription.
 *
 * An editor that leaves the page ends its subscriptions itself. What this
 * returns ends them too, and stops passing requests on: for when Home
 * Assistant drops the frame, and its document goes with the editor still
 * in it.
 */
export function bridgeContexts(editor: HTMLElement): () => void {
  const main = homeAssistantWindow();
  const frame = window.frameElement;
  if (!main || !frame) {
    return () => {};
  }

  // Each callback of the editor, once, with what ends its subscription. A
  // provider that asks again hands back the one it has: kept as it is.
  const ours = new WeakSet<ContextCallback>();
  const passedOn = new WeakMap<ContextCallback, ContextCallback>();
  const unsubscribers = new Map<ContextCallback, () => void>();
  const passOn = (callback: ContextCallback): ContextCallback => {
    if (ours.has(callback)) {
      return callback;
    }

    let passed = passedOn.get(callback);
    if (!passed) {
      passed = (value, unsubscribe) => {
        if (unsubscribe) {
          unsubscribers.set(callback, unsubscribe);
        }
        callback(value, unsubscribe);
      };
      ours.add(passed);
      passedOn.set(callback, passed);
    }
    return passed;
  };

  const forward = (event: Event) => {
    const request = event as ContextRequest;
    event.stopPropagation();

    // Home Assistant's own kind of event, as one of its elements fires it.
    const forwarded = new main.Event("context-request", {
      bubbles: true,
      composed: true,
    }) as ContextRequest;
    Object.assign(forwarded, {
      context: request.context,
      contextTarget:
        request.contextTarget ?? (event.composedPath()[0] as Element),
      callback: passOn(request.callback),
      subscribe: request.subscribe,
    });
    frame.dispatchEvent(forwarded);
  };

  editor.addEventListener("context-request", forward);
  return () => {
    editor.removeEventListener("context-request", forward);
    // Ending one twice does nothing: the editor may have ended it already.
    for (const unsubscribe of unsubscribers.values()) {
      unsubscribe();
    }
    unsubscribers.clear();
  };
}

/**
 * Every custom property of Home Assistant's page as it is now, the theme
 * and light or dark included, as values to set on an element of the panel.
 */
export function pageVariables(): Record<string, string> {
  const main = homeAssistantWindow();
  if (!main) {
    return {};
  }

  const variables: Record<string, string> = {};
  const style = main.getComputedStyle(main.document.documentElement);
  for (const name of Array.from(style)) {
    if (name.startsWith("--")) {
      variables[name] = style.getPropertyValue(name);
    }
  }
  return variables;
}

/**
 * Lets the styles of Home Assistant's elements into the panel's shadow
 * roots, once a page. Only where the browser refuses them, and only in
 * the panel: the setter does what it always did, and only on a refusal
 * for a root of the panel sets the same list again, with a twin in the
 * panel's document for every sheet the browser refused.
 *
 * Twins, not `<style>` elements: CodeMirror adds its own sheet to the
 * list it reads back, `[its sheet, ...root.adoptedStyleSheets]`. A twin
 * is in that list and stays. Style elements are not, and the next
 * assignment would leave the editor without its own styles, like the room
 * its toolbar needs above the first line.
 */
function letStylesIn(main: HomeAssistantWindow): void {
  if (main.spookPanelDocuments) {
    main.spookPanelDocuments.add(document);
    return;
  }

  const panelDocuments = new WeakSet<Document>([document]);
  main.spookPanelDocuments = panelDocuments;

  const prototype = main.ShadowRoot.prototype;
  const property = Object.getOwnPropertyDescriptor(
    prototype,
    "adoptedStyleSheets",
  );
  const set = property?.set;
  if (!property || !set) {
    return;
  }

  Object.defineProperty(prototype, "adoptedStyleSheets", {
    ...property,
    set(this: ShadowRoot, sheets: CSSStyleSheet[]) {
      try {
        set.call(this, sheets);
      } catch (error) {
        if (!panelDocuments.has(this.ownerDocument)) {
          throw error;
        }

        const document = this.ownerDocument;
        set.call(
          this,
          sheets.map((sheet) => twinIn(document, sheet)),
        );
      }
    },
  });
}

// The twins in each document of the panel, one per sheet of Home
// Assistant's page: every editor in a panel shares them, the way every
// editor on Home Assistant's page shares the originals.
const twins = new WeakMap<Document, WeakMap<CSSStyleSheet, CSSStyleSheet>>();

/**
 * The sheet as one of the document's own: the sheet itself when it is,
 * a twin with the same rules when it is not.
 */
function twinIn(document: Document, sheet: CSSStyleSheet): CSSStyleSheet {
  const Sheet = (document.defaultView as (Window & typeof globalThis) | null)
    ?.CSSStyleSheet;
  // Already the document's own: an `instanceof`, written so TypeScript
  // does not take every sheet for one of the panel's.
  if (!Sheet || Object.prototype.isPrototypeOf.call(Sheet.prototype, sheet)) {
    return sheet;
  }

  let ofDocument = twins.get(document);
  if (!ofDocument) {
    ofDocument = new WeakMap();
    twins.set(document, ofDocument);
  }

  let twin = ofDocument.get(sheet);
  if (!twin) {
    twin = new Sheet();
    twin.replaceSync(
      Array.from(sheet.cssRules)
        .map((rule) => rule.cssText)
        .join("\n"),
    );
    ofDocument.set(sheet, twin);
  }
  return twin;
}

/** Waits for a promise, but not forever: undefined after the timeout. */
function withTimeout<T>(promise: Promise<T>): Promise<T | undefined> {
  return Promise.race([
    promise,
    new Promise<undefined>((resolve) =>
      setTimeout(() => resolve(undefined), LOAD_TIMEOUT_IN_MS),
    ),
  ]);
}
