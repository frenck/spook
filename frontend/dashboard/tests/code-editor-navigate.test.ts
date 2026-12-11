import { afterEach, describe, expect, it, vi } from "vitest";
import {
  goTo,
  installNavigate,
  isModSelect,
  navigateCard,
  type NavigateTarget,
  opener,
  readUsage,
  targetAt,
} from "../src/code-editor/navigate";

const entity = (state = "on") => ({
  state,
  attributes: {},
  last_changed: "",
  last_updated: "",
  context: { id: "", parent_id: null, user_id: null },
});

const HASS = {
  states: {
    "light.kitchen": entity(),
    "sun.sun": entity("above_horizon"),
    "script.wake_up": entity("off"),
  },
  // Only in the registry: disabled, so it has no state.
  entities: {
    "light.kitchen": { entity_id: "light.kitchen", platform: "hue" },
    "switch.disabled": { entity_id: "switch.disabled", platform: "shelly" },
    "script.wake_up": { entity_id: "script.wake_up", platform: "script" },
  },
  services: {
    light: { turn_on: {} },
    script: { turn_on: {}, morning: {} },
  },
} as never;

/** What the text names at the `‸`, without the marker. */
const at = (marked: string, yaml = true, side: -1 | 1 = 1) => {
  const position = marked.indexOf("‸");
  return targetAt(marked.replace("‸", ""), position, side, yaml, HASS);
};

describe("targetAt in YAML", () => {
  it("finds an entity ID as a value", () => {
    expect(at("entity_id: light.kit‸chen")).toEqual({
      kind: "entity",
      entityId: "light.kitchen",
      from: 11,
      to: 24,
      actedOn: false,
    });
  });

  it("finds a quoted entity ID, by what is between the quotes", () => {
    expect(at(`entity: "light.kit‸chen"`)).toMatchObject({
      entityId: "light.kitchen",
      from: 9,
      to: 22,
    });
    expect(at(`entity: 'sun.s‸un'`)).toMatchObject({ entityId: "sun.sun" });
  });

  it("finds an entity ID in a list, and in a flow list", () => {
    const list = "entity_id:\n  - sun.sun\n  - light.kit‸chen\n";
    expect(at(list)).toMatchObject({ entityId: "light.kitchen" });

    const flow = "entity_id: [sun.sun, 'light.kit‸chen']";
    expect(at(flow)).toMatchObject({
      entityId: "light.kitchen",
      from: 22,
      to: 35,
    });
    expect(at("entity_id: [sun.s‸un, light.kitchen]")).toMatchObject({
      entityId: "sun.sun",
    });
  });

  it("finds an entity only the registry has", () => {
    expect(at("entity_id: switch.disab‸led")).toMatchObject({
      entityId: "switch.disabled",
    });
  });

  it("says whether an action acts on the entity", () => {
    const target = [
      "actions:",
      "  - action: script.turn_on",
      "    target:",
      "      entity_id: script.wake‸_up",
    ].join("\n");
    expect(at(target)).toMatchObject({ actedOn: true });

    const list = [
      "- action: light.turn_on",
      "  data:",
      "    entity_id:",
      "      - light.kit‸chen",
    ].join("\n");
    expect(at(list)).toMatchObject({ actedOn: true });

    const old = "- service: script.turn_on\n  entity_id: script.wake‸_up\n";
    expect(at(old)).toMatchObject({ actedOn: true });

    const trigger =
      "triggers:\n  - trigger: state\n    entity_id: script.wake‸_up\n";
    expect(at(trigger)).toMatchObject({ actedOn: false });

    // A script run by its own action takes `data:` as its variables.
    const variables = [
      "- action: script.morning",
      "  data:",
      "    entity_id: script.wake‸_up",
    ].join("\n");
    expect(at(variables)).toMatchObject({ actedOn: false });
    const turnOn = variables.replace("script.morning", "script.turn_on");
    expect(at(turnOn)).toMatchObject({ actedOn: true });
  });

  it("finds the script of an action, by the old key too", () => {
    expect(at("- action: script.mor‸ning")).toEqual({
      kind: "script",
      scriptId: "morning",
      from: 10,
      to: 24,
    });
    expect(at("- service: script.mor‸ning")).toMatchObject({
      scriptId: "morning",
    });
  });

  it("finds no script for an action of the script integration itself", () => {
    expect(at("- action: script.turn‸_on")).toBeUndefined();
  });

  it("finds nothing for an action that is no script, or a script Home Assistant lacks", () => {
    expect(at("- action: light.turn‸_on")).toBeUndefined();
    expect(at("- action: script.even‸ing")).toBeUndefined();
  });

  it("finds nothing for the action of a button on a card", () => {
    expect(at("tap_action:\n  action: light.kit‸chen\n")).toBeUndefined();
    expect(at("tap_action:\n  action: script.mor‸ning\n")).toBeUndefined();
  });

  it("finds nothing for an entity Home Assistant does not have", () => {
    expect(at("entity_id: light.cell‸ar")).toBeUndefined();
  });

  it("finds nothing on a key", () => {
    expect(at("light.kit‸chen: on")).toBeUndefined();
  });

  it("finds nothing in a comment of YAML", () => {
    expect(at("# entity_id: light.kit‸chen")).toBeUndefined();
    expect(at("entity_id: sun.sun # light.kit‸chen")).toBeUndefined();
  });

  it("finds nothing in a block of text, or a value with more in it", () => {
    expect(at("message: |\n  light.kit‸chen\n")).toBeUndefined();
    expect(at("message: turn on light.kit‸chen")).toBeUndefined();
  });

  it("finds nothing in a flow list it does not read", () => {
    expect(at("entity_id: [[light.kit‸chen]]")).toBeUndefined();
    // An escaped quote does not end a quoted item.
    expect(
      at("entity_id: ['Bob''s, light.kit‸chen, room', sun.sun]"),
    ).toBeUndefined();
    expect(
      at('entity_id: ["Bob\\"s, light.kit‸chen, room", sun.sun]'),
    ).toBeUndefined();
    expect(at("entity_id: ['Bob''s', light.kit‸chen]")).toMatchObject({
      entityId: "light.kitchen",
    });
    // An apostrophe inside a plain item opens no quote.
    expect(at("entity_id: [Bob's light, light.kit‸chen]")).toMatchObject({
      entityId: "light.kitchen",
    });
    expect(at("entity_id: [light.kit‸chen,\n  sun.sun]")).toBeUndefined();
  });

  it("finds nothing next to an entity ID, by the side of the mouse", () => {
    const text = "entity_id: light.kitchen";
    expect(targetAt(text, 11, 1, true, HASS)).toBeDefined();
    expect(targetAt(text, 11, -1, true, HASS)).toBeUndefined();
    expect(targetAt(text, 24, -1, true, HASS)).toBeDefined();
    expect(targetAt(text, 24, 1, true, HASS)).toBeUndefined();
  });
});

describe("targetAt in a template", () => {
  it("finds an entity ID in a string of a template", () => {
    expect(at(`value: "{{ states('light.kit‸chen') }}"`)).toEqual({
      kind: "entity",
      entityId: "light.kitchen",
      from: 19,
      to: 32,
      actedOn: false,
    });
    expect(
      at("{{ is_state('sun.s‸un', 'above_horizon') }}", false),
    ).toMatchObject({ entityId: "sun.sun" });
    expect(
      at("{% if is_state('sun.s‸un', 'x') %}y{% endif %}", false),
    ).toMatchObject({ entityId: "sun.sun" });
  });

  it("undoes the quotes of YAML around the template", () => {
    expect(at(`value: '{{ states(''light.kit‸chen'') }}'`)).toMatchObject({
      entityId: "light.kitchen",
      from: 20,
      to: 33,
    });
  });

  it("finds `states.light.kitchen`", () => {
    expect(at("{{ states.light.kit‸chen.state }}", false)).toEqual({
      kind: "entity",
      entityId: "light.kitchen",
      from: 3,
      to: 23,
      actedOn: false,
    });
    expect(at("{{ sta‸tes.sun.sun }}", false)).toMatchObject({
      entityId: "sun.sun",
    });
  });

  it("finds nothing for `states` of something else", () => {
    expect(at("{{ trigger.states.light.kit‸chen }}", false)).toBeUndefined();
  });

  it("finds nothing where the template makes its own `states`", () => {
    expect(
      at("{% set states = x %}{{ states.light.kit‸chen }}", false),
    ).toBeUndefined();
  });

  it("finds nothing in a comment of Jinja, or in raw", () => {
    expect(at("{# states('light.kit‸chen') #}", false)).toBeUndefined();
    expect(
      at("{% raw %}{{ states('light.kit‸chen') }}{% endraw %}", false),
    ).toBeUndefined();
  });

  it("finds nothing in a template in a comment of YAML", () => {
    expect(at("# {{ states('light.kit‸chen') }}")).toBeUndefined();
  });

  it("finds nothing on a variable of the template itself", () => {
    expect(
      at("{% set kitchen = 'light.kitchen' %}{{ states(kit‸chen) }}", false),
    ).toBeUndefined();
  });

  it("finds nothing in a string still being typed", () => {
    expect(at("{{ states('light.kit‸chen", false)).toBeUndefined();
  });

  it("does not read the YAML around a template as YAML", () => {
    expect(at("value: '{{ x }}' light.kit‸chen")).toBeUndefined();
  });

  it("reads no YAML in jinja2 mode", () => {
    expect(at("entity_id: light.kit‸chen", false)).toBeUndefined();
  });
});

describe("isModSelect", () => {
  afterEach(() => vi.restoreAllMocks());

  const select = (init: MouseEventInit) =>
    isModSelect(new MouseEvent("mousedown", { button: 0, ...init }));

  it("takes Ctrl, and nothing more, outside macOS", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    expect(select({ ctrlKey: true })).toBe(true);
    expect(select({})).toBe(false);
    expect(select({ metaKey: true })).toBe(false);
    expect(select({ ctrlKey: true, shiftKey: true })).toBe(false);
    expect(select({ ctrlKey: true, altKey: true })).toBe(false);
    expect(select({ ctrlKey: true, button: 2 })).toBe(false);
  });

  it("takes Cmd on macOS", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    expect(select({ metaKey: true })).toBe(true);
    expect(select({ ctrlKey: true })).toBe(false);
  });
});

/*
 * An editor in a frame on Home Assistant's page, like the preview in
 * Spook's panel. happy-dom loads no frames: a document of its own, with
 * an element of this page as its window's `frameElement`. What reaches
 * the frame's document stays there, as in a browser, and a link nobody
 * took is one the frame follows itself.
 */
const inFrame = () => {
  const frame = document.body.appendChild(document.createElement("div"));
  const frameDocument = document.implementation.createHTMLDocument();
  Object.defineProperty(frameDocument, "defaultView", {
    value: { frameElement: frame },
  });

  const frameVisited: string[] = [];
  frameDocument.addEventListener("click", (event) => {
    const link = event
      .composedPath()
      .find((node) => (node as HTMLElement).tagName === "A") as
      HTMLAnchorElement | undefined;
    if (link && !event.defaultPrevented) {
      event.preventDefault();
      frameVisited.push(new URL(link.href).pathname);
    }
  });

  // happy-dom hands an event of such a document on to this page's window:
  // a browser stops it at the frame's own.
  for (const type of ["click", "hass-more-info"]) {
    frameDocument.addEventListener(type, (event) => event.stopPropagation());
  }

  const editor = frameDocument.body.appendChild(
    frameDocument.createElement("div"),
  );
  return { editor, frame, frameDocument, frameVisited };
};

// Home Assistant's page: the more-info dialogs it opens, and the pages it
// goes to on a select on a link.
const listen = () => {
  const opened: string[] = [];
  const visited: string[] = [];
  const onMoreInfo = (event: Event) =>
    opened.push((event as CustomEvent).detail.entityId);
  // What Home Assistant does with a select on a link: its own navigate.
  const onClick = (event: MouseEvent) => {
    const link = event
      .composedPath()
      .find((node) => (node as HTMLElement).tagName === "A") as
      HTMLAnchorElement | undefined;
    if (link) {
      event.preventDefault();
      visited.push(new URL(link.href).pathname);
    }
  };
  window.addEventListener("hass-more-info", onMoreInfo);
  window.addEventListener("click", onClick);
  const editor = document.body.appendChild(document.createElement("div"));
  return {
    editor,
    opened,
    visited,
    stop: () => {
      window.removeEventListener("hass-more-info", onMoreInfo);
      window.removeEventListener("click", onClick);
      editor.remove();
    },
  };
};

describe("opener", () => {
  const admin = (isAdmin: boolean, callWS = vi.fn()) =>
    ({ ...(HASS as object), user: { is_admin: isAdmin }, callWS }) as never;

  const entityTarget = (entityId: string, actedOn = false): NavigateTarget => ({
    kind: "entity",
    entityId,
    from: 0,
    to: 1,
    actedOn,
  });

  it("opens the more-info dialog of an entity, from the editor", async () => {
    const { editor, opened, stop } = listen();
    await opener(entityTarget("light.kitchen"), editor, admin(false))!();
    expect(opened).toEqual(["light.kitchen"]);
    stop();
  });

  it("opens the editor of the script of an action, for an administrator", async () => {
    const { editor, visited, stop } = listen();
    const script: NavigateTarget = {
      kind: "script",
      scriptId: "morning",
      from: 0,
      to: 1,
    };
    await opener(script, editor, admin(true))!();
    expect(visited).toEqual(["/config/script/edit/morning"]);
    expect(opener(script, editor, admin(false))).toBeUndefined();
    stop();
  });

  it("opens a script an action acts on in its editor, by its key", async () => {
    const { editor, visited, opened, stop } = listen();
    const callWS = vi.fn(() =>
      Promise.resolve({ platform: "script", unique_id: "wake_up_key" }),
    );
    await opener(
      entityTarget("script.wake_up", true),
      editor,
      admin(true, callWS),
    )!();
    expect(callWS).toHaveBeenCalledWith({
      type: "config/entity_registry/get",
      entity_id: "script.wake_up",
    });
    expect(visited).toEqual(["/config/script/edit/wake_up_key"]);
    expect(opened).toEqual([]);
    stop();
  });

  it("opens nothing for a script the registry does not know as one", async () => {
    const { editor, visited, opened, stop } = listen();
    const callWS = vi.fn(() => Promise.resolve({ platform: "template" }));
    await opener(
      entityTarget("script.wake_up", true),
      editor,
      admin(true, callWS),
    )!();
    expect(visited).toEqual([]);
    expect(opened).toEqual([]);
    stop();
  });

  it("opens the more-info dialog of a script elsewhere, or for anybody else", async () => {
    const { editor, opened, stop } = listen();
    await opener(entityTarget("script.wake_up"), editor, admin(true))!();
    await opener(entityTarget("script.wake_up", true), editor, admin(false))!();
    expect(opened).toEqual(["script.wake_up", "script.wake_up"]);
    stop();
  });

  it("leaves no link behind", () => {
    const { editor, stop } = listen();
    goTo(editor, "/config/script/edit/morning");
    expect(editor.querySelector("a")).toBeNull();
    stop();
  });

  it("reaches Home Assistant's page from an editor in a frame", async () => {
    const { opened, visited, stop } = listen();
    const { editor, frameVisited } = inFrame();

    await opener(entityTarget("light.kitchen"), editor, admin(false))!();
    await opener(
      { kind: "script", scriptId: "morning" } as NavigateTarget,
      editor,
      admin(true),
    )!();

    // Home Assistant opened and went there: the frame itself went nowhere.
    expect(opened).toEqual(["light.kitchen"]);
    expect(visited).toEqual(["/config/script/edit/morning"]);
    expect(frameVisited).toEqual([]);
    expect(document.querySelector("a")).toBeNull();
    stop();
  });
});

describe("readUsage", () => {
  it("counts the places by kind", () => {
    expect(
      readUsage({
        uses: {
          automation: [{}, {}, {}, {}],
          script: [],
          dashboard: [{}],
        },
        not_read: { unsure: [{}, {}] },
      }),
    ).toEqual({ kinds: { automation: 4, dashboard: 1 } });
  });

  it("reads nothing from an answer of another shape", () => {
    expect(readUsage(undefined)).toBeUndefined();
    expect(readUsage({ uses: null })).toBeUndefined();
  });
});

describe("navigateCard", () => {
  const translate = (key: string, values?: Record<string, unknown>) =>
    `${key}${values ? JSON.stringify(values) : ""}`;
  const card = (usage?: Parameters<typeof navigateCard>[1]) =>
    navigateCard(
      "light.kitchen",
      usage,
      translate as never,
      (key) => key,
      "👻 Spook",
      "en",
    );

  it("says by what the entity is used, with a link to X-ray", () => {
    const shown = card({ kinds: { automation: 4, script: 1 } });
    expect(shown.textContent).toContain("navigate.used_by");
    expect(shown.textContent).toContain(
      'navigate.kinds.automation{\\"count\\":4}, navigate.kinds.script{\\"count\\":1}',
    );
    expect(shown.querySelector("a")?.getAttribute("href")).toBe(
      "/spook/xray/entity/light.kitchen",
    );
    expect(shown.textContent).toContain("navigate.open");
    expect(shown.textContent).toContain("👻 Spook");
  });

  it("has Home Assistant go to X-ray from an editor in a frame", () => {
    const { opened, visited, stop } = listen();
    const { editor, frameVisited } = inFrame();
    const link = editor
      .appendChild(card({ kinds: { automation: 1 } }))
      .querySelector("a")!;

    link.click();
    expect(visited).toEqual(["/spook/xray/entity/light.kitchen"]);
    expect(frameVisited).toEqual([]);

    // One for a new tab stays the browser's.
    link.dispatchEvent(
      new MouseEvent("click", { bubbles: true, ctrlKey: true }),
    );
    expect(visited).toHaveLength(1);
    expect(frameVisited).toEqual(["/spook/xray/entity/light.kitchen"]);
    expect(opened).toEqual([]);
    stop();
  });

  it("says found nowhere, never unused", () => {
    const shown = card({ kinds: {} });
    expect(shown.textContent).toContain("navigate.found_nowhere");
    expect(shown.textContent).not.toContain("count");
  });

  it("says only how to open it without what X-ray said", () => {
    const shown = card();
    expect(shown.textContent).not.toContain("navigate.used_by");
    expect(shown.textContent).not.toContain("navigate.found_nowhere");
    expect(shown.querySelector("a")).toBeNull();
    expect(shown.textContent).toContain("navigate.open");
  });
});

describe("installNavigate", () => {
  afterEach(() => vi.useRealTimers());

  const install = ({
    on = true,
    mode = "yaml",
    isAdmin = true,
    callWS = vi.fn(() =>
      Promise.resolve({
        uses: { automation: [{}, {}] },
        not_read: { unsure: [] },
      }),
    ),
    strings = () => Promise.resolve((key: string) => key),
  }: {
    on?: boolean;
    mode?: string;
    isAdmin?: boolean;
    callWS?: ReturnType<typeof vi.fn>;
    strings?: () => Promise<(key: string) => string>;
  } = {}) => {
    const appended: unknown[] = [];
    class StateEffect {
      static appendConfig = {
        of: (extension: unknown) => appended.push(extension),
      };
    }
    let hover:
      | ((view: unknown, position: number, side: number) => Promise<unknown>)
      | undefined;
    let mousedown: ((event: MouseEvent, view: unknown) => boolean) | undefined;
    const hoverTooltip = vi.fn((source: typeof hover) => {
      hover = source;
      return source;
    });

    let text = "";
    const dom = document.createElement("div");
    const view = Object.assign(
      new (class {
        static scrollIntoView = () => new StateEffect();
        static domEventHandlers = (handlers: {
          mousedown: typeof mousedown;
        }) => {
          mousedown = handlers.mousedown;
          return handlers;
        };
      })(),
      {
        dom,
        dispatch: vi.fn(),
        state: { doc: { toString: () => text } },
        // One character a pixel, on one line.
        posAtCoords: ({ x }: { x: number }) => (x < text.length ? x : null),
        coordsAtPos: (position: number) => ({ left: position }),
      },
    );
    const editor = Object.assign(
      document.body.appendChild(document.createElement("div")),
      { mode },
    );
    const opened: string[] = [];
    editor.addEventListener("hass-more-info", (event) =>
      opened.push((event as CustomEvent).detail.entityId),
    );
    const hass = {
      ...(HASS as object),
      user: { is_admin: isAdmin },
      language: "en",
      callWS,
    };

    installNavigate(
      editor,
      view,
      { hoverTooltip },
      {
        on: () => on,
        hass: () => hass as never,
        strings: strings as never,
        stringKey: (key) => key,
        source: "👻 Spook",
      },
    );

    const ask = (marked: string) => {
      const position = marked.indexOf("‸");
      text = marked.replace("‸", "");
      return hover!(view, position, 1) as Promise<{
        pos: number;
        end: number;
        create: () => { dom: HTMLElement };
      } | null>;
    };

    // A select at the `‸`, with Ctrl held unless said otherwise.
    const select = (
      marked: string,
      init: MouseEventInit = { ctrlKey: true },
    ) => {
      text = marked.replace("‸", "");
      const event = new MouseEvent("mousedown", {
        button: 0,
        clientX: marked.indexOf("‸"),
        ...init,
      });
      return mousedown!(event, view);
    };

    return { appended, dom, ask, select, opened, callWS, editor };
  };

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("adds a hover and a handler of selects", () => {
    expect(install().appended).toHaveLength(2);
  });

  it("shows where X-ray finds an entity used", async () => {
    const { ask, callWS } = install();
    const tooltip = await ask("entity_id: light.kit‸chen");
    expect(tooltip).toMatchObject({ pos: 11, end: 24 });
    expect(callWS).toHaveBeenCalledWith({
      type: "spook/xray/impact",
      entity_id: "light.kitchen",
    });
    const shown = tooltip!.create().dom;
    expect(shown.textContent).toContain("navigate.used_by");
    expect(shown.querySelector("a")).not.toBeNull();
  });

  it("asks X-ray once for the same entity, a while", async () => {
    const { ask, callWS } = install();
    await ask("entity_id: light.kit‸chen");
    await ask("entity_id: light.‸kitchen");
    expect(callWS).toHaveBeenCalledOnce();
  });

  it("asks X-ray again once what it said is old", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { ask, callWS } = install();
    await ask("entity_id: light.kit‸chen");
    vi.setSystemTime(Date.now() + 60_000);
    await ask("entity_id: light.kit‸chen");
    expect(callWS).toHaveBeenCalledTimes(2);
  });

  it("asks nothing, and says no use, for somebody who is no administrator", async () => {
    const { ask, callWS } = install({ isAdmin: false });
    const tooltip = await ask("entity_id: light.kit‸chen");
    const shown = tooltip!.create().dom;
    expect(callWS).not.toHaveBeenCalled();
    expect(shown.textContent).not.toContain("navigate.used_by");
    expect(shown.textContent).not.toContain("navigate.found_nowhere");
    expect(shown.textContent).toContain("navigate.open");
  });

  it("shows the card without the use when X-ray does not answer", async () => {
    const { ask } = install({
      callWS: vi.fn(() => Promise.reject({ code: "not_loaded" })),
    });
    const shown = (await ask("entity_id: light.kit‸chen"))!.create().dom;
    expect(shown.textContent).not.toContain("navigate.used_by");
    expect(shown.textContent).toContain("navigate.open");
  });

  it("stops waiting for X-ray when the mouse leaves the editor", async () => {
    const { ask, dom } = install({
      callWS: vi.fn(() => new Promise<never>(() => undefined)),
    });
    const pending = ask("entity_id: light.kit‸chen");
    await Promise.resolve();
    dom.dispatchEvent(new Event("mouseleave"));
    expect(await pending).toBeNull();
  });

  it("shows nothing when the mouse left while the strings still loaded", async () => {
    let loaded: (translate: (key: string) => string) => void = () => {};
    const { ask, dom } = install({
      strings: () => new Promise((resolve) => (loaded = resolve)),
    });
    const pending = ask("entity_id: light.kit‸chen");
    await new Promise((resolve) => setTimeout(resolve));
    dom.dispatchEvent(new Event("mouseleave"));
    loaded((key) => key);
    expect(await pending).toBeNull();
  });

  it("stops waiting for X-ray when the mouse rests elsewhere", async () => {
    const { ask } = install({
      callWS: vi.fn(() => new Promise<never>(() => undefined)),
    });
    const pending = ask("entity_id: light.kit‸chen");
    await Promise.resolve();
    expect(await ask("entity_‸id: light.kitchen")).toBeNull();
    expect(await pending).toBeNull();
  });

  it("shows no hover on the script of an action, or an unknown entity", async () => {
    const { ask } = install();
    expect(await ask("- action: script.mor‸ning")).toBeNull();
    expect(await ask("entity_id: light.cell‸ar")).toBeNull();
  });

  it("opens the more-info dialog on a Ctrl select of an entity", () => {
    const { select, opened } = install();
    expect(select("entity_id: light.kit‸chen")).toBe(true);
    expect(opened).toEqual(["light.kitchen"]);
  });

  it("leaves a Ctrl select on anything else to CodeMirror", () => {
    const { select, opened } = install();
    expect(select("entity_id: light.cell‸ar")).toBe(false);
    expect(select("entity_‸id: light.kitchen")).toBe(false);
    expect(select("# entity_id: light.kit‸chen")).toBe(false);
    expect(opened).toEqual([]);
  });

  it("leaves a plain select, or one with Shift, to CodeMirror", () => {
    const { select, opened } = install();
    expect(select("entity_id: light.kit‸chen", {})).toBe(false);
    expect(
      select("entity_id: light.kit‸chen", { ctrlKey: true, shiftKey: true }),
    ).toBe(false);
    expect(opened).toEqual([]);
  });

  it("leaves a script of an action to CodeMirror for somebody who is no administrator", () => {
    const { select } = install({ isAdmin: false });
    expect(select("- action: script.mor‸ning")).toBe(false);
  });

  it("does nothing while switched off, or in another mode", async () => {
    const off = install({ on: false });
    expect(off.select("entity_id: light.kit‸chen")).toBe(false);
    expect(await off.ask("entity_id: light.kit‸chen")).toBeNull();

    const other = install({ mode: "javascript" });
    expect(other.select("entity_id: light.kit‸chen")).toBe(false);
    expect(await other.ask("entity_id: light.kit‸chen")).toBeNull();
  });
});
