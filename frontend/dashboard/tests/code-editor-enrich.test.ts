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

// The field `@codemirror/lint` keeps its diagnostics in, and the effect that
// adds the lint extension to a state that has none.
const LINT_FIELD = { name: "lintState" };
const APPEND_CONFIG = { name: "appendConfig" };

const fakeEditor = ({
  mode = "jinja2",
  readOnly = false,
  loaded = true,
  held = [],
}: {
  mode?: string;
  readOnly?: boolean;
  loaded?: boolean;
  held?: Diagnostic[];
} = {}) => {
  let listener: ((update: unknown) => void) | undefined;
  const sent: Diagnostic[][] = [];

  class StateEffect {
    static appendConfig = {
      of: (extension: unknown) => ({ extension }),
      ...APPEND_CONFIG,
    };
  }

  // A state as CodeMirror makes one. What `@codemirror/lint` holds is
  // decorations, each with the diagnostics it is a piece of.
  class EditorState {
    static create = () => new EditorState(doc(""));
    constructor(public doc: Doc) {}
    field(field: unknown) {
      if (field !== LINT_FIELD) {
        return undefined;
      }
      return {
        diagnostics: {
          between: (
            _from: number,
            _to: number,
            callback: (from: number, to: number, value: unknown) => void,
          ) => {
            for (const diagnostic of held) {
              callback(diagnostic.from, diagnostic.to, {
                spec: { diagnostics: [diagnostic] },
              });
            }
          },
        },
      };
    }
  }

  class EditorView {
    static updateListener = {
      of: (callback: (update: unknown) => void) => {
        listener = callback;
        return callback;
      },
    };
    static scrollIntoView = () => new StateEffect();

    state = new EditorState(doc(TEXT));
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
          lintKeymap: [{ key: "Mod-Shift-m", run: vi.fn(() => true) }],
          setDiagnostics: (state: EditorState, diagnostics: Diagnostic[]) => ({
            effects: [
              { type: DIAGNOSTICS, ...effect(diagnostics) },
              // Only a state without lint gets the extension.
              ...(state === view.state
                ? []
                : [
                    {
                      value: [LINT_FIELD],
                      is: (type: unknown) => type === StateEffect.appendConfig,
                    },
                  ]),
            ],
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
      view.state = new EditorState(doc(change.text));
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
    // Spook's template checks: nothing to say, unless a test says so.
    callWS: vi.fn(async () => ({ findings: [] })),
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

  it("keeps a YAML error that was there before Spook", async () => {
    const { enrich } = await loadEnrich();
    const { editor, sent } = fakeEditor({ mode: "yaml", held: [YAML_ERROR] });

    enrich(editor);
    await settle();

    const last = sent[sent.length - 1];
    expect(last).toHaveLength(2);
    expect(last[0]).toEqual(YAML_ERROR);
    expect(TEXT.slice(last[1].from, last[1].to)).toBe(HINT);
  });

  it("tries its strings again when they did not load", async () => {
    const hass = (
      document.querySelector("home-assistant") as unknown as {
        hass: { loadBackendTranslation: ReturnType<typeof vi.fn> };
      }
    ).hass;
    const working = hass.loadBackendTranslation.getMockImplementation()!;
    hass.loadBackendTranslation.mockRejectedValueOnce(new Error("gone"));
    hass.loadBackendTranslation.mockImplementation(working);
    const { enrich } = await loadEnrich();
    const first = fakeEditor();
    const second = fakeEditor();

    enrich(first.editor);
    await settle();
    expect(first.sent).toEqual([]);

    enrich(second.editor);
    await settle();
    expect(second.sent).toHaveLength(1);
  });

  it("says nothing when switched off while its strings load", async () => {
    const hass = (
      document.querySelector("home-assistant") as unknown as {
        hass: { loadBackendTranslation: unknown };
      }
    ).hass;
    let loaded: (localize: (key: string) => string) => void = () => {};
    hass.loadBackendTranslation = vi.fn(
      () => new Promise((resolve) => (loaded = resolve)),
    );
    const { enrich } = await loadEnrich();
    const { editor, sent } = fakeEditor();

    enrich(editor);
    await settle();
    sendUserData?.({ value: { code_editor: false } });
    loaded((key) => key);
    await settle();

    expect(sent.every((diagnostics) => diagnostics.length === 0)).toBe(true);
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

  it("puts the Format button on a template, and takes it off when switched off", async () => {
    window.customIcons = {
      spook: { getIcon: async () => ({ path: "M0 0H24V24H0Z" }) },
    };
    const { enrich } = await loadEnrich();
    const { editor } = fakeEditor();
    const button = () =>
      (
        (editor as { toolbarItems?: { id?: string }[] }).toolbarItems ?? []
      ).filter((item) => item.id === "spook-format-template");

    enrich(editor);
    await settle();
    expect(button()).toHaveLength(1);

    sendUserData?.({ value: { code_editor: false } });
    await settle();
    expect(button()).toEqual([]);

    delete window.customIcons;
  });

  it("counts every problem in the editor on the Problems button, after Format", async () => {
    window.customIcons = {
      spook: { getIcon: async () => ({ path: "M0 0H24V24H0Z" }) },
    };
    const { enrich } = await loadEnrich();
    // What the editor holds: Home Assistant's YAML error to start with.
    const held: Diagnostic[] = [YAML_ERROR];
    const { editor, homeAssistantSets } = fakeEditor({ held });
    const toolbar = () =>
      (
        (editor as { toolbarItems?: { id?: string; label?: string }[] })
          .toolbarItems ?? []
      ).map(({ id, label }) => `${id} ${label}`);

    enrich(editor);
    await settle();
    expect(toolbar()).toEqual([
      "spook-format-template component.spook.config_panel.code_editor.format.label",
      'spook-problems component.spook.config_panel.code_editor.problems.label {"count":1}',
    ]);

    held.push({ ...YAML_ERROR, from: 2, to: 3, message: "another" });
    homeAssistantSets([...held]);
    await settle();
    expect(toolbar()[1]).toContain('{"count":2}');

    held.length = 0;
    homeAssistantSets([]);
    await settle();
    expect(toolbar()).toHaveLength(1);

    held.push(YAML_ERROR);
    homeAssistantSets([YAML_ERROR]);
    await settle();
    sendUserData?.({ value: { code_editor: false } });
    await settle();
    expect(toolbar()).toEqual([]);

    delete window.customIcons;
  });

  it("colours the editor as the user picked, live, read-only ones too, and stops when switched off", async () => {
    const { enrich } = await loadEnrich();
    (
      document.querySelector("home-assistant") as unknown as {
        hass: { themes: unknown };
      }
    ).hass.themes = { darkMode: false, theme: "default", themes: {} };
    const { editor } = fakeEditor({ readOnly: true });
    const background = () =>
      editor.style.getPropertyValue("--card-background-color");

    enrich(editor);
    await settle();
    expect(background()).toBe("");

    sendUserData?.({ value: { code_editor_mode: "dark" } });
    expect(background()).toBe("#1c1c1c");

    sendUserData?.({ value: { code_editor_mode: "dark", code_editor: false } });
    expect(background()).toBe("");

    sendUserData?.({ value: { code_editor_mode: "light" } });
    expect(background()).toBe("#ffffff");

    sendUserData?.({ value: {} });
    expect(background()).toBe("");
  });

  describe("with what the template repairs would say", () => {
    const UNKNOWN = {
      from: 10,
      to: 23,
      severity: "warning",
      kind: "unknown_entity",
      key: "unknown_entity",
      placeholders: { entity_id: "light.kitchen" },
    };

    const homeAssistant = () =>
      (
        document.querySelector("home-assistant") as unknown as {
          hass: { callWS: ReturnType<typeof vi.fn> };
        }
      ).hass;

    it("asks Home Assistant, and shows the answer next to the hints", async () => {
      homeAssistant().callWS.mockResolvedValue({ findings: [UNKNOWN] });
      const { enrich, SOURCE } = await loadEnrich();
      const { editor, sent } = fakeEditor({ mode: "yaml" });

      enrich(editor);
      await settle();

      expect(homeAssistant().callWS).toHaveBeenCalledWith({
        type: "spook/template/check",
        text: TEXT,
        mode: "yaml",
        context: expect.any(Object),
      });
      const last = sent[sent.length - 1];
      expect(last).toHaveLength(2);
      expect(TEXT.slice(last[0].from, last[0].to)).toBe(HINT);
      expect(last[1]).toEqual({
        from: 10,
        to: 23,
        severity: "warning",
        source: SOURCE,
        message: `component.spook.config_panel.code_editor.check.unknown_entity ${JSON.stringify(
          { entity_id: "light.kitchen" },
        )}`,
      });
    });

    it("puts a Replace button on a finding with a certain replacement", async () => {
      homeAssistant().callWS.mockResolvedValue({
        findings: [
          {
            ...UNKNOWN,
            key: "unknown_entity_renamed_to",
            placeholders: {
              entity_id: "light.kitchen",
              renamed_to: "light.keuken",
              renamed_on: "2026-12-01",
            },
          },
        ],
      });
      const { enrich } = await loadEnrich();
      const { editor, sent } = fakeEditor();

      enrich(editor);
      await settle();

      const [, renamed] = sent[sent.length - 1];
      const [replace] = renamed.actions!;
      expect(replace.name).toBe(
        `component.spook.config_panel.code_editor.quick_fix.replace ${JSON.stringify(
          { value: "light.keuken" },
        )}`,
      );

      // The text as it is when the button is pressed, in one change.
      const pressOn = (text: string, from: number) => {
        const dispatch = vi.fn();
        const state = {
          doc: { toString: () => text },
          sliceDoc: (start: number, end: number) => text.slice(start, end),
        };
        replace.apply({ state, dispatch }, from, from + 13);
        return dispatch;
      };

      expect(pressOn(TEXT, 10)).toHaveBeenCalledWith({
        changes: { from: 10, to: 23, insert: "light.keuken" },
        userEvent: "input.complete",
      });
      // Typed in front of it since: the finding moved along.
      expect(pressOn(`  ${TEXT}`, 12)).toHaveBeenCalledWith({
        changes: { from: 12, to: 25, insert: "light.keuken" },
        userEvent: "input.complete",
      });
      // Typed over since: nothing is replaced.
      expect(
        pressOn("{{ states.light.kitchex.state }}", 10),
      ).not.toHaveBeenCalled();
    });

    it("puts no button on a finding without a certain replacement", async () => {
      homeAssistant().callWS.mockResolvedValue({ findings: [UNKNOWN] });
      const { enrich } = await loadEnrich();
      const { editor, sent } = fakeEditor();

      enrich(editor);
      await settle();

      expect(sent[sent.length - 1][1].actions).toBeUndefined();
    });

    it("drops an answer about text that changed since", async () => {
      let answer: (value: unknown) => void = () => {};
      homeAssistant().callWS.mockImplementation(
        () => new Promise((resolve) => (answer = resolve)),
      );
      const { enrich } = await loadEnrich();
      const { editor, view, sent } = fakeEditor();

      enrich(editor);
      await settle();
      view.state = new (view.state.constructor as new (doc: unknown) => never)(
        doc(`${TEXT} `),
      );
      answer({ findings: [UNKNOWN] });
      await vi.advanceTimersByTimeAsync(0);

      expect(sent).toEqual([]);
    });

    it("leaves out what points past the text, or has no string", async () => {
      homeAssistant().callWS.mockResolvedValue({
        findings: [
          { ...UNKNOWN, to: TEXT.length + 1 },
          { ...UNKNOWN, from: 5, to: 2 },
        ],
      });
      const { enrich } = await loadEnrich();
      const { editor, sent } = fakeEditor();

      enrich(editor);
      await settle();

      expect(sent[sent.length - 1]).toHaveLength(1);
    });

    it("keeps the hints when Home Assistant does not know the command, and stops asking", async () => {
      homeAssistant().callWS.mockRejectedValue({ code: "unknown_command" });
      const { enrich } = await loadEnrich();
      const { editor, sent } = fakeEditor();

      enrich(editor);
      await settle();
      enrich(fakeEditor().editor);
      await settle();

      expect(sent[sent.length - 1]).toHaveLength(1);
      expect(homeAssistant().callWS).toHaveBeenCalledTimes(1);
    });

    it("asks again while Spook reloads, a few times, and the hints go out meanwhile", async () => {
      homeAssistant()
        .callWS.mockRejectedValueOnce({ code: "not_loaded" })
        .mockRejectedValueOnce({ code: "not_loaded" })
        .mockResolvedValue({ findings: [UNKNOWN] });
      const { enrich } = await loadEnrich();
      const { editor, sent } = fakeEditor();

      enrich(editor);
      await settle();
      expect(sent[sent.length - 1]).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(2000);
      expect(homeAssistant().callWS).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(2000);

      expect(homeAssistant().callWS).toHaveBeenCalledTimes(3);
      expect(sent[sent.length - 1]).toHaveLength(2);
    });

    it("stops asking again after a few tries", async () => {
      homeAssistant().callWS.mockRejectedValue({ code: "not_loaded" });
      const { enrich } = await loadEnrich();
      const { editor } = fakeEditor();

      enrich(editor);
      await settle();
      await vi.advanceTimersByTimeAsync(60_000);

      // The first ask, and five more.
      expect(homeAssistant().callWS).toHaveBeenCalledTimes(6);
    });

    it("drops asking again once the text changed, or the editor is gone", async () => {
      homeAssistant().callWS.mockRejectedValue({ code: "not_loaded" });
      const { enrich } = await loadEnrich();
      const { editor, view, homeAssistantSets } = fakeEditor();

      enrich(editor);
      await settle();
      // Typed on: the change asks anew, once, after its own short wait.
      homeAssistantSets([], { text: `${TEXT} ` });
      await settle();
      expect(homeAssistant().callWS).toHaveBeenCalledTimes(2);

      view.dom.remove();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(homeAssistant().callWS).toHaveBeenCalledTimes(2);
    });

    it("does not ask again on any other failure", async () => {
      homeAssistant().callWS.mockRejectedValue({ code: "unknown_error" });
      const { enrich } = await loadEnrich();
      const { editor, sent } = fakeEditor();

      enrich(editor);
      await settle();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(homeAssistant().callWS).toHaveBeenCalledTimes(1);
      expect(sent[sent.length - 1]).toHaveLength(1);
    });

    it("drops an answer of an older round that comes back after a newer one", async () => {
      const answers: ((value: unknown) => void)[] = [];
      homeAssistant().callWS.mockImplementation(
        () => new Promise((resolve) => answers.push(resolve)),
      );
      const { enrich } = await loadEnrich();
      const { editor, sent } = fakeEditor();

      enrich(editor);
      await settle();
      // Switched off and on again while the first round waits: the same
      // text, asked again.
      sendUserData?.({ value: { code_editor: false } });
      sendUserData?.({ value: { code_editor: true } });
      await settle();
      expect(answers).toHaveLength(2);

      answers[1]({ findings: [] });
      await vi.advanceTimersByTimeAsync(0);
      answers[0]({ findings: [UNKNOWN] });
      await vi.advanceTimersByTimeAsync(0);

      expect(sent[sent.length - 1]).toHaveLength(1);
    });

    it("does not wait for an answer that never comes", async () => {
      homeAssistant().callWS.mockImplementation(() => new Promise(() => {}));
      const { enrich } = await loadEnrich();
      const { editor, sent } = fakeEditor();

      enrich(editor);
      await settle();
      expect(sent).toEqual([]);
      await vi.advanceTimersByTimeAsync(5000);

      expect(sent[sent.length - 1]).toHaveLength(1);
    });
  });
});

describe("Live triggers and conditions in the code editor", () => {
  afterEach(() => {
    vi.doUnmock("../src/code-editor/live-triggers");
  });

  it("are added to a read-only editor too, once, and follow its updates and the switch", async () => {
    const refresh = vi.fn();
    const install = vi.fn(() => refresh);
    vi.doMock("../src/code-editor/live-triggers", () => ({
      installLiveTriggers: install,
    }));
    const { enrich } = await loadEnrich();
    const { editor, view } = fakeEditor({ mode: "yaml", readOnly: true });

    enrich(editor);
    enrich(editor);
    expect(install).toHaveBeenCalledTimes(1);
    expect(install.mock.calls[0]).toEqual(
      expect.arrayContaining([editor, view]),
    );
    // Only the live part: the rest stays out of a read-only editor.
    expect(view.dispatch).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(2);

    await settle();
    refresh.mockClear();
    sendUserData?.({ value: { code_editor: false } });
    expect(refresh).toHaveBeenCalled();
  });
});

describe("The switches of each part in the code editor", () => {
  afterEach(() => {
    vi.doUnmock("../src/code-editor/inlay-hints");
    vi.doUnmock("../src/code-editor/previews");
    vi.doUnmock("../src/code-editor/live-triggers");
  });

  /** Enriches an editor, and hands over what each part was installed with. */
  const installParts = async (mode = "yaml") => {
    const refreshHints = vi.fn();
    const refreshPreviews = vi.fn();
    const refreshLive = vi.fn();
    const installInlayHints = vi.fn(() => refreshHints);
    const installPreviews = vi.fn(() => refreshPreviews);
    const installLiveTriggers = vi.fn(() => refreshLive);
    vi.doMock("../src/code-editor/inlay-hints", () => ({ installInlayHints }));
    vi.doMock("../src/code-editor/previews", () => ({ installPreviews }));
    vi.doMock("../src/code-editor/live-triggers", () => ({
      installLiveTriggers,
    }));
    const { enrich } = await loadEnrich();
    const { editor, sent } = fakeEditor({ mode });
    enrich(editor);
    await settle();

    const options = (install: { mock: { calls: unknown[][] } }) =>
      install.mock.calls[0][3] as {
        kinds?: () => ReadonlySet<string>;
        on?: () => boolean;
        labels?: () => unknown;
      };
    return {
      sent,
      hints: options(installInlayHints),
      previews: options(installPreviews),
      live: options(installLiveTriggers),
      refreshes: [refreshHints, refreshPreviews, refreshLive],
    };
  };

  it("has every part on when nothing is kept", async () => {
    const { hints, previews, live } = await installParts();

    expect([...hints.kinds!()]).toEqual([
      "entity",
      "area",
      "device",
      "floor",
      "label",
    ]);
    expect([...previews.kinds!()]).toEqual(["icon", "color"]);
    expect(live.on!()).toBe(true);
  });

  it("switches one part off, and leaves the others on", async () => {
    const { hints, previews, live } = await installParts();

    sendUserData?.({ value: { code_editor_area_names: false } });
    expect([...hints.kinds!()]).toEqual(["entity", "device", "floor", "label"]);
    expect([...previews.kinds!()]).toEqual(["icon", "color"]);

    sendUserData?.({ value: { code_editor_color_previews: false } });
    expect([...hints.kinds!()]).toHaveLength(5);
    expect([...previews.kinds!()]).toEqual(["icon"]);
    expect(live.on!()).toBe(true);

    sendUserData?.({ value: { code_editor_live_triggers: false } });
    expect(live.on!()).toBe(false);
    expect([...previews.kinds!()]).toEqual(["icon", "color"]);
  });

  it("switches every part off with the switch of it all", async () => {
    const { hints, previews, live } = await installParts();

    sendUserData?.({ value: { code_editor: false } });
    expect(hints.kinds!().size).toBe(0);
    expect(previews.kinds!().size).toBe(0);
    expect(live.on!()).toBe(false);
  });

  it("tells every open editor at once when a part flips, and not otherwise", async () => {
    const { refreshes } = await installParts();
    for (const refresh of refreshes) {
      refresh.mockClear();
    }

    // Another theme flips no switch.
    sendUserData?.({ value: { code_editor_theme: "nord" } });
    for (const refresh of refreshes) {
      expect(refresh).not.toHaveBeenCalled();
    }

    sendUserData?.({
      value: { code_editor_theme: "nord", code_editor_floor_names: false },
    });
    for (const refresh of refreshes) {
      expect(refresh).toHaveBeenCalledTimes(1);
    }
  });

  it("says nothing of templates with their checks switched off", async () => {
    const { enrich } = await loadEnrich();
    const { editor, sent } = fakeEditor();

    enrich(editor);
    await settle();
    expect(sent[sent.length - 1]).toHaveLength(1);

    sendUserData?.({ value: { code_editor_template_checks: false } });
    await settle();
    expect(sent[sent.length - 1]).toEqual([]);

    sendUserData?.({ value: {} });
    await settle();
    expect(sent[sent.length - 1]).toHaveLength(1);
  });

  it("asks for the labels once, and redraws when they change", async () => {
    const hass = (
      document.querySelector("home-assistant") as unknown as {
        hass: {
          connection: Record<string, unknown>;
          callWS: ReturnType<typeof vi.fn>;
        };
      }
    ).hass;
    let labelsChanged: (() => void) | undefined;
    let ready: (() => void) | undefined;
    hass.connection.subscribeEvents = vi.fn(async (callback: () => void) => {
      labelsChanged = callback;
      return async () => {};
    });
    hass.connection.addEventListener = vi.fn(
      (_event: string, callback: () => void) => {
        ready = callback;
      },
    );
    let names = [{ label_id: "evening", name: "Avond" }];
    hass.callWS = vi.fn(async (message: { type: string }) =>
      message.type === "config/label_registry/list" ? names : { findings: [] },
    );
    const { hints, refreshes } = await installParts();
    const asked = () =>
      hass.callWS.mock.calls.filter(
        ([message]) =>
          (message as { type: string }).type === "config/label_registry/list",
      ).length;

    expect(hints.labels!()).toBeUndefined();
    await settle();
    expect(hints.labels!()).toEqual({ evening: { name: "Avond" } });
    hints.labels!();
    expect(asked()).toBe(1);

    refreshes[0].mockClear();
    names = [{ label_id: "evening", name: "Evening at last" }];
    labelsChanged?.();
    await settle();
    expect(hints.labels!()).toEqual({ evening: { name: "Evening at last" } });
    expect(refreshes[0]).toHaveBeenCalled();

    ready?.();
    await settle();
    expect(asked()).toBe(3);
  });
});
