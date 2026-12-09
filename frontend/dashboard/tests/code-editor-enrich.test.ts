import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Diagnostic } from "../src/code-editor/enrich";

/*
 * Home Assistant's code editor, as far as the chunk reaches into it: the
 * view and its class, the class of an effect, and `setDiagnostics` of its
 * own CodeMirror. Each diagnostics list Home Assistant's CodeMirror is sent
 * lands in `sent`.
 */

const DIAGNOSTICS = { name: "setDiagnostics" };
const TEXT = "{{ states.light.kitchen.state }}";
const HINT = "states.light.kitchen.state";

interface Doc {
  toString(): string;
}

const doc = (text: string): Doc => ({ toString: () => text });

const effect = (value: Diagnostic[]) => ({
  value,
  is: (type: unknown) => type === DIAGNOSTICS,
});

const fakeEditor = ({
  mode = "jinja2",
  readOnly = false,
  loaded = true,
}: { mode?: string; readOnly?: boolean; loaded?: boolean } = {}) => {
  let listener: ((update: unknown) => void) | undefined;
  const sent: Diagnostic[][] = [];

  class StateEffect {
    static appendConfig = { of: (extension: unknown) => ({ extension }) };
  }

  class EditorView {
    static updateListener = {
      of: (callback: (update: unknown) => void) => {
        listener = callback;
        return callback;
      },
    };
    static scrollIntoView = () => new StateEffect();

    state = { doc: doc(TEXT) };
    dom = document.body.appendChild(document.createElement("div"));
    dispatch = vi.fn((transaction: { effects?: unknown }) => {
      const effects = transaction.effects as
        { value: Diagnostic[] }[] | undefined;
      if (Array.isArray(effects)) {
        sent.push(effects[0].value);
      }
    });
  }

  const view = new EditorView();
  const editor = Object.assign(document.createElement("ha-code-editor"), {
    codemirror: view,
    mode,
    readOnly,
    _loadedCodeMirror: loaded
      ? {
          setDiagnostics: (_state: unknown, diagnostics: Diagnostic[]) => ({
            effects: [{ type: DIAGNOSTICS, ...effect(diagnostics) }],
          }),
        }
      : undefined,
  });

  /** Home Assistant sets diagnostics of its own, like a YAML error. */
  const homeAssistantSets = (
    diagnostics: Diagnostic[],
    change?: { text: string },
  ) => {
    const startState = { doc: view.state.doc };
    if (change) {
      view.state = { doc: doc(change.text) };
    }
    listener?.({
      docChanged: Boolean(change),
      startState,
      state: view.state,
      changes: { mapPos: (position: number) => position },
      transactions: [{ effects: [effect(diagnostics)] }],
    });
  };

  return { editor, view, sent, homeAssistantSets };
};

const YAML_ERROR: Diagnostic = {
  from: 0,
  to: 1,
  severity: "error",
  message: "bad indentation",
};

// The switch of the user, as Home Assistant's store of each user sends it.
let sendUserData: ((event: { value: unknown }) => void) | undefined;

const loadEnrich = async () => {
  vi.resetModules();
  return import("../src/code-editor/enrich");
};

beforeEach(() => {
  vi.useFakeTimers();
  const hass = {
    states: { "light.kitchen": { state: "on" } },
    services: {},
    connection: {
      subscribeMessage: vi.fn(
        async (callback: (event: { value: unknown }) => void) => {
          sendUserData = callback;
          callback({ value: null });
          return async () => {};
        },
      ),
    },
    loadBackendTranslation: vi.fn(
      async () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key} ${JSON.stringify(values)}` : key,
    ),
  };
  document.body.appendChild(
    Object.assign(document.createElement("home-assistant"), { hass }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  sendUserData = undefined;
});

const settle = () => vi.advanceTimersByTimeAsync(300);

describe("Spook in the code editor", () => {
  it("leaves an editor without Home Assistant's CodeMirror alone", async () => {
    const { enrich } = await loadEnrich();
    const { editor, view } = fakeEditor({ loaded: false });

    enrich(editor);
    await settle();

    expect(view.dispatch).not.toHaveBeenCalled();
  });

  it("leaves an editor without a view, or one that is read-only, alone", async () => {
    const { enrich } = await loadEnrich();
    const { editor, view } = fakeEditor({ readOnly: true });

    expect(() =>
      enrich(document.createElement("ha-code-editor")),
    ).not.toThrow();
    enrich(editor);
    await settle();

    expect(view.dispatch).not.toHaveBeenCalled();
  });

  it("leaves an editor alone when its view is not what Spook knows", async () => {
    const { enrich } = await loadEnrich();
    const { editor } = fakeEditor();
    const view = { state: { doc: doc(TEXT) }, dispatch: vi.fn() };
    editor.codemirror = view as never;

    enrich(editor);
    await settle();

    expect(view.dispatch).not.toHaveBeenCalled();
  });

  it("flags states.domain.object.state, with the ghost and a Replace", async () => {
    const { enrich, SOURCE } = await loadEnrich();
    const { editor, sent } = fakeEditor();

    enrich(editor);
    // The second update of the same editor changes nothing.
    enrich(editor);
    await settle();

    expect(sent).toHaveLength(1);
    const [hint] = sent[0];
    expect(TEXT.slice(hint.from, hint.to)).toBe(HINT);
    expect(hint).toMatchObject({
      severity: "info",
      source: SOURCE,
      message: `component.spook.config_panel.code_editor.states_hint.message ${JSON.stringify(
        { replacement: "states('light.kitchen')", entity_id: "light.kitchen" },
      )}`,
    });
    expect(SOURCE).toBe("👻 Spook");

    const press = vi.fn();
    hint.actions![0].apply({ dispatch: press }, hint.from, hint.to);
    expect(hint.actions![0].name).toBe(
      "component.spook.config_panel.code_editor.states_hint.replace",
    );
    expect(press).toHaveBeenCalledWith({
      changes: { from: 3, to: 29, insert: "states('light.kitchen')" },
    });
  });

  it("works in YAML mode too, and nowhere else", async () => {
    const { enrich } = await loadEnrich();
    const yaml = fakeEditor({ mode: "yaml" });
    const other = fakeEditor({ mode: "javascript" });

    enrich(yaml.editor);
    enrich(other.editor);
    await settle();

    expect(yaml.sent).toHaveLength(1);
    expect(other.sent).toEqual([]);
  });

  it("keeps Home Assistant's YAML error next to its own", async () => {
    const { enrich } = await loadEnrich();
    const { editor, sent, homeAssistantSets } = fakeEditor({ mode: "yaml" });

    enrich(editor);
    await settle();
    homeAssistantSets([YAML_ERROR]);
    await settle();

    const last = sent[sent.length - 1];
    expect(last).toHaveLength(2);
    expect(last[0]).toBe(YAML_ERROR);
    expect(TEXT.slice(last[1].from, last[1].to)).toBe(HINT);
  });

  it("keeps a YAML error Home Assistant sets inside the change it is about", async () => {
    const { enrich } = await loadEnrich();
    const { editor, sent, homeAssistantSets } = fakeEditor({ mode: "yaml" });
    const changed = `${TEXT} {{ states.light.kitchen.attributes.color }}`;

    enrich(editor);
    await settle();
    homeAssistantSets([YAML_ERROR], { text: changed });
    await settle();

    const last = sent[sent.length - 1];
    expect(last[0]).toBe(YAML_ERROR);
    expect(
      last.slice(1).map(({ from, to }) => changed.slice(from, to)),
    ).toEqual([HINT, "states.light.kitchen.attributes.color"]);
  });

  it("says nothing while the user has it switched off, and clears on switching off", async () => {
    const { enrich } = await loadEnrich();
    const { editor, sent } = fakeEditor();

    enrich(editor);
    await settle();
    expect(sent).toHaveLength(1);

    sendUserData?.({ value: { code_editor: false } });
    await settle();
    expect(sent[sent.length - 1]).toEqual([]);

    sendUserData?.({ value: { code_editor: true } });
    await settle();
    expect(sent[sent.length - 1]).toHaveLength(1);
  });

  it("waits for the switch before saying anything", async () => {
    const { enrich } = await loadEnrich();
    const hass = (
      document.querySelector("home-assistant") as unknown as {
        hass: { connection: { subscribeMessage: unknown } };
      }
    ).hass;
    hass.connection.subscribeMessage = vi.fn(
      async (callback: (event: { value: unknown }) => void) => {
        sendUserData = callback;
        return async () => {};
      },
    );
    const { editor, sent } = fakeEditor();

    enrich(editor);
    await settle();
    expect(sent).toEqual([]);

    sendUserData?.({ value: { code_editor: false } });
    await settle();
    expect(sent).toEqual([]);
  });
});
