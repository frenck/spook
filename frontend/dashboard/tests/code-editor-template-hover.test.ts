import { afterEach, describe, expect, it, vi } from "vitest";
import {
  expressionAt,
  freeNames,
  installTemplateHover,
  renderedCard,
  renderOnce,
  valueText,
} from "../src/code-editor/template-hover";
import { jinjaCharacters, tokenize } from "../src/code-editor/state-values";

/** The expression at the `‸` of a text, without the marker. */
const at = (marked: string, yaml = true) => {
  const position = marked.indexOf("‸");
  return expressionAt(marked.replace("‸", ""), position, yaml);
};

describe("expressionAt", () => {
  it("finds the expression in a quoted YAML string", () => {
    const found = at(`value: "{{ states('sun‸.sun') }}"`);
    expect(found).toMatchObject({
      template: "{{ states('sun.sun') }}",
      from: 8,
      to: 31,
      needs: undefined,
    });
  });

  it("undoes the escapes of the YAML string", () => {
    expect(at(`value: '{{ states(''sun‸.sun'') }}'`)?.template).toBe(
      "{{ states('sun.sun') }}",
    );
    expect(at(`value: "{{ states(\\"sun‸.sun\\") }}"`)?.template).toBe(
      `{{ states("sun.sun") }}`,
    );
  });

  it("finds nothing where the YAML string ends inside the expression", () => {
    expect(at(`value: '{{ states('sun‸.sun') }}'`)).toBeUndefined();
    expect(at(`value: "{{ '\\n' ‸}}"`)).toBeUndefined();
  });

  it("finds the expression in a plain YAML value and a block", () => {
    expect(at("value: >\n  {{ now‸() }}\n")?.template).toBe("{{ now() }}");
    expect(at("value: x {{ now‸() }}")?.template).toBe("{{ now() }}");
  });

  it("finds the expression in jinja2 mode, YAML or not", () => {
    expect(at("# {{ now‸() }}", false)?.template).toBe("{{ now() }}");
    expect(at("Hi {{ now‸() }} there", false)?.template).toBe("{{ now() }}");
  });

  it("keeps whitespace control", () => {
    expect(at("value: '{{- now‸() -}}'")?.template).toBe("{{- now() -}}");
  });

  it("covers the braces too", () => {
    const text = "value: '{{ now() }}'";
    expect(expressionAt(text, 8, true)?.template).toBe("{{ now() }}");
    expect(expressionAt(text, 19, true)?.template).toBe("{{ now() }}");
    expect(expressionAt(text, 7, true)).toBeUndefined();
    expect(expressionAt(text, 20, true)).toBeUndefined();
  });

  it("finds nothing outside an expression", () => {
    expect(at("val‸ue: '{{ now() }}'")).toBeUndefined();
    expect(at("value: '{{ now() }}' ‸")).toBeUndefined();
    expect(at("{% if tr‸ue %}x{% endif %}", false)).toBeUndefined();
  });

  it("finds nothing where a `}}` ends the block early", () => {
    expect(at("{{ {'x': 1}‸}} }", false)).toBeUndefined();
    expect(at('{{ "}}‸" }}', false)).toBeUndefined();
  });

  it("finds nothing in an expression still being typed", () => {
    expect(at("value: '{{ now(‸")).toBeUndefined();
  });

  it("finds nothing in a comment of Jinja, or in raw", () => {
    expect(at("{# {{ now‸() }} #}", false)).toBeUndefined();
    expect(
      at("{% raw %}{{ now‸() }}{% endraw %} {{ now() }}", false),
    ).toBeUndefined();
    expect(
      at("{% raw %}{{ now() }}{% endraw %} {{ now‸() }}", false)?.template,
    ).toBe("{{ now() }}");
  });

  it("finds nothing in a YAML comment", () => {
    expect(at("# value: {{ now‸() }}")).toBeUndefined();
    expect(at("value: 1 # {{ now‸() }}")).toBeUndefined();
    expect(at("value: '# {{ now‸() }}'")?.template).toBe("{{ now() }}");
  });
});

describe("context", () => {
  it("needs the context for what only the place fills in", () => {
    for (const name of [
      "trigger",
      "this",
      "repeat",
      "wait",
      "variables",
      "loop",
      "value_json",
    ]) {
      expect(at(`value: "{{ ${name}.x‸ }}"`)?.needs).toBe(name);
    }
  });

  it("needs the context for a name the template sets around it", () => {
    expect(at("{% set x = 1 %}{{ x‸ + 1 }}", false)?.needs).toBe("x");
    expect(
      at("{% for light in lights %}{{ light‸ }}{% endfor %}", false)?.needs,
    ).toBe("light");
    expect(
      at("{% macro f(level) %}{{ level‸ }}{% endmacro %}", false)?.needs,
    ).toBe("level");
    expect(at("{% set block %}x{% endset %}{{ block‸ }}", false)?.needs).toBe(
      "block",
    );
    expect(
      at("{% from 'tools.jinja' import shout %}{{ shout‸('x') }}", false)
        ?.needs,
    ).toBe("shout");
  });

  it("needs the context for a global the template makes its own", () => {
    expect(at("{% set now = 5 %}{{ now‸ }}", false)?.needs).toBe("now");
  });

  it("needs the context for a filtered block set", () => {
    expect(
      at("{% set now | trim %}x{% endset %}{{ now‸ == 'x' }}", false)?.needs,
    ).toBe("now");
  });

  it("needs the context for a response variable of the same name", () => {
    const yaml =
      "- action: calendar.get_events\n  response_variable: states\n- value: '{{ states‸(''sun.sun'') }}'";
    expect(at(yaml)?.needs).toBe("states");
  });

  it("finds nothing for a string over more lines of YAML", () => {
    expect(at("value: >-\n  {{ 'a\n  b‸' }}")).toBeUndefined();
  });

  it("reads no definition in a comment or in raw", () => {
    expect(
      at("{# {% set now = 5 %} #}{{ now‸() }}", false)?.needs,
    ).toBeUndefined();
    expect(
      at("{% raw %}{% set now = 5 %}{% endraw %}{{ now‸() }}", false)?.needs,
    ).toBeUndefined();
  });

  it("needs the context for a variable or a field of the YAML", () => {
    const yaml = "variables:\n  level: 5\nvalue: '{{ level‸ * 2 }}'";
    expect(at(yaml)?.needs).toBe("level");
    expect(at("variables: {now: 5}\nvalue: '{{ now‸() }}'")?.needs).toBe("now");
    expect(at("variables:\n  \"now\": 5\nvalue: '{{ now‸() }}'")?.needs).toBe(
      "now",
    );
    const field = "fields:\n  states:\n    name: X\nvalue: '{{ states‸ }}'";
    expect(at(field)?.needs).toBe("states");
  });

  it("does not need the context for Home Assistant's own names", () => {
    expect(at("value: '{{ states(''sun.sun'') | upper‸ }}'")?.needs).toBe(
      undefined,
    );
    expect(
      at("value: '{{ now() is defined and float(1, default=0)‸ }}'")?.needs,
    ).toBe(undefined);
  });
});

describe("freeNames", () => {
  const names = (template: string) =>
    [...freeNames(tokenize(jinjaCharacters(template, 0, undefined)!))].sort();

  it("leaves out attributes, filters, tests, arguments and keywords", () => {
    expect(
      names(
        "{{ states.sun.sun.state | lower if x is not defined else y(default=z) }}",
      ),
    ).toEqual(["states", "x", "y", "z"]);
  });

  it("leaves out strings", () => {
    expect(names("{{ states('trigger.x') }}")).toEqual(["states"]);
  });
});

/** A connection that answers the way `render_template` does. */
function fakeConnection(
  answer: (
    callback: (message: unknown) => void,
  ) => Promise<() => Promise<void>>,
) {
  const sent: unknown[] = [];
  const connection = {
    subscribeMessage: vi.fn(
      (
        callback: (message: unknown) => void,
        message: unknown,
        options?: unknown,
      ) => {
        sent.push({ message, options });
        return answer(callback);
      },
    ),
  };
  return { connection: connection as never, sent };
}

describe("renderOnce", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("takes the first result, and unsubscribes right away", async () => {
    const unsubscribe = vi.fn(() => Promise.resolve());
    const { connection, sent } = fakeConnection(async (callback) => {
      setTimeout(() => {
        callback({ result: "above_horizon", listeners: {} });
        callback({ result: "below_horizon", listeners: {} });
      });
      return unsubscribe;
    });

    const rendered = await renderOnce(
      connection,
      "{{ states('sun.sun') }}",
      new AbortController().signal,
    );
    expect(rendered).toEqual({ kind: "value", value: "above_horizon" });
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(sent).toEqual([
      {
        message: {
          type: "render_template",
          template: "{{ states('sun.sun') }}",
          strict: true,
          report_errors: true,
          timeout: 3,
        },
        options: { resubscribe: false },
      },
    ]);
  });

  it("unsubscribes when the answer came before the confirmation", async () => {
    const unsubscribe = vi.fn(() => Promise.resolve());
    const { connection } = fakeConnection(async (callback) => {
      callback({
        error: "UndefinedError: 'trigger' is undefined",
        level: "ERROR",
      });
      return unsubscribe;
    });

    const rendered = await renderOnce(
      connection,
      "{{ trigger }}",
      new AbortController().signal,
    );
    expect(rendered).toEqual({ kind: "context", name: "trigger" });
    await Promise.resolve();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("waits past a warning for the result", async () => {
    const { connection } = fakeConnection(async (callback) => {
      setTimeout(() => {
        callback({ error: "Template variable warning", level: "WARNING" });
        callback({ result: "above_horizon", listeners: {} });
      });
      return () => Promise.resolve();
    });

    expect(
      await renderOnce(
        connection,
        "{{ states('sun.sun') }}",
        new AbortController().signal,
      ),
    ).toEqual({ kind: "value", value: "above_horizon" });
  });

  it("says an error of the render as one", async () => {
    const { connection } = fakeConnection(async (callback) => {
      setTimeout(() =>
        callback({
          error: "UndefinedError: 'None' has no attribute 'state'",
          level: "ERROR",
        }),
      );
      return () => Promise.resolve();
    });

    expect(
      await renderOnce(
        connection,
        "{{ states.sensor.missing.state }}",
        new AbortController().signal,
      ),
    ).toEqual({
      kind: "error",
      message: "UndefinedError: 'None' has no attribute 'state'",
    });
  });

  it("says an error of the template Home Assistant refused", async () => {
    const { connection } = fakeConnection(() =>
      Promise.reject({
        code: "template_error",
        message: "Exceeded maximum execution time of 3.0s",
      }),
    );
    expect(
      await renderOnce(connection, "{{ x }}", new AbortController().signal),
    ).toEqual({
      kind: "error",
      message: "Exceeded maximum execution time of 3.0s",
    });
  });

  it("says nothing to a user Home Assistant does not render for", async () => {
    const { connection } = fakeConnection(() =>
      Promise.reject({ code: "unauthorized", message: "Unauthorized" }),
    );
    expect(
      await renderOnce(connection, "{{ x }}", new AbortController().signal),
    ).toBeUndefined();
  });

  it("gives up after the timeout, and still unsubscribes", async () => {
    vi.useFakeTimers();
    const unsubscribe = vi.fn(() => Promise.resolve());
    const { connection } = fakeConnection(async () => unsubscribe);

    const rendered = renderOnce(
      connection,
      "{{ now() }}",
      new AbortController().signal,
      1000,
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(await rendered).toBeUndefined();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("stops when the hover went, even before the confirmation", async () => {
    const unsubscribe = vi.fn(() => Promise.resolve());
    let confirm: (stop: () => Promise<void>) => void = () => {};
    const { connection } = fakeConnection(
      () =>
        new Promise((resolve) => {
          confirm = resolve;
        }),
    );

    const controller = new AbortController();
    const rendered = renderOnce(connection, "{{ now() }}", controller.signal);
    controller.abort();
    expect(await rendered).toBeUndefined();

    confirm(unsubscribe);
    await Promise.resolve();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("asks nothing when the hover is gone already", async () => {
    const { connection, sent } = fakeConnection(
      async () => () => Promise.resolve(),
    );
    const controller = new AbortController();
    controller.abort();
    expect(
      await renderOnce(connection, "{{ now() }}", controller.signal),
    ).toBeUndefined();
    expect(sent).toHaveLength(0);
  });
});

describe("renderedCard", () => {
  const translate = (key: string, values?: Record<string, unknown>) =>
    `${key}${values ? ` ${JSON.stringify(values)}` : ""}`;
  const stringKey = (key: string) => key;
  const card = (rendered: Parameters<typeof renderedCard>[0]) =>
    renderedCard(rendered, translate, stringKey, "👻 Spook");

  it("shows the value as text, never as HTML", () => {
    const shown = card({ kind: "value", value: "<b>bold</b>" });
    expect(shown.querySelector("b")).toBeNull();
    expect(shown.textContent).toContain("<b>bold</b>");
    expect(shown.textContent).toContain("template_hover.now");
    expect(shown.textContent).toContain("👻 Spook");
  });

  it("shows anything but text the way JSON writes it", () => {
    expect(valueText(5)).toBe("5");
    expect(valueText([1, "a"])).toBe('[1,"a"]');
    expect(valueText(null)).toBe("null");
  });

  it("cuts long output, and says so", () => {
    const shown = card({ kind: "value", value: "x".repeat(600) });
    expect(shown.textContent).toContain(`${"x".repeat(500)}…`);
    expect(shown.textContent).not.toContain("x".repeat(501));
    expect(shown.textContent).toContain(
      'template_hover.shortened {"count":600}',
    );
  });

  it("says blank output is blank", () => {
    expect(card({ kind: "value", value: "  " }).textContent).toContain(
      "template_hover.blank",
    );
  });

  it("says what the expression needs, or the error", () => {
    expect(card({ kind: "context", name: "trigger" }).textContent).toContain(
      'template_hover.context {"name":"trigger"}',
    );
    expect(
      card({ kind: "error", message: "TypeError: bad\n  at line 1" })
        .textContent,
    ).toContain('template_hover.error {"error":"TypeError: bad"}');
  });
});

describe("installTemplateHover", () => {
  const install = (on: boolean, mode = "yaml") => {
    const appended: unknown[] = [];
    class StateEffect {
      static appendConfig = {
        of: (extension: unknown) => appended.push(extension),
      };
    }
    let hover:
      | ((view: unknown, position: number, side: number) => Promise<unknown>)
      | undefined;
    const hoverTooltip = vi.fn((source: typeof hover) => {
      hover = source;
      return source;
    });
    const dom = document.createElement("div");
    const view = Object.assign(
      new (class {
        static scrollIntoView = () => new StateEffect();
      })(),
      { dom, dispatch: vi.fn() },
    );
    const editor = Object.assign(document.createElement("div"), { mode });

    let answer: ((message: unknown) => void) | undefined;
    const unsubscribe = vi.fn(() => Promise.resolve());
    const subscribeMessage = vi.fn((callback: (message: unknown) => void) => {
      answer = callback;
      return Promise.resolve(unsubscribe);
    });
    const hass = { connection: { subscribeMessage } };

    installTemplateHover(
      editor,
      view,
      { hoverTooltip },
      {
        on: () => on,
        hass: () => hass as never,
        strings: () => Promise.resolve((key: string) => key),
        stringKey: (key) => key,
        source: "👻 Spook",
      },
    );

    const ask = (marked: string) => {
      const position = marked.indexOf("‸");
      const text = marked.replace("‸", "");
      return hover!(
        { state: { doc: { toString: () => text } } },
        position,
        1,
      ) as Promise<{
        pos: number;
        end: number;
        create: () => { dom: HTMLElement };
      } | null>;
    };
    return {
      appended,
      dom,
      ask,
      subscribeMessage,
      unsubscribe,
      answer: (message: unknown) => answer!(message),
    };
  };

  it("adds a hover, and shows what Home Assistant rendered", async () => {
    const { appended, ask, answer, unsubscribe } = install(true);
    expect(appended).toHaveLength(1);

    const pending = ask("value: '{{ now‸() }}'");
    await Promise.resolve();
    answer({ result: "2026-12-10 12:00:00", listeners: {} });
    const tooltip = await pending;
    expect(tooltip).toMatchObject({ pos: 8, end: 19 });
    expect(tooltip!.create().dom.textContent).toContain("2026-12-10 12:00:00");
    await Promise.resolve();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("renders the same expression once a hover", async () => {
    const { ask, answer, subscribeMessage } = install(true);
    const first = ask("value: '{{ now‸() }}'");
    // CodeMirror asks again after an update of the editor.
    const second = ask("value: '{{ now(‸) }}'");
    await Promise.resolve();
    answer({ result: "now", listeners: {} });
    await Promise.all([first, second]);
    await ask("value: '{{ now()‸ }}'");
    expect(subscribeMessage).toHaveBeenCalledOnce();
  });

  it("stops a render when the mouse rests off the expression", async () => {
    const { ask, unsubscribe } = install(true);
    const pending = ask("value: '{{ now‸() }}'");
    await Promise.resolve();
    expect(await ask("val‸ue: '{{ now() }}'")).toBeNull();
    expect(await pending).toBeNull();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("stops a render when the mouse leaves the editor", async () => {
    const { ask, dom, unsubscribe } = install(true);
    const pending = ask("value: '{{ now‸() }}'");
    await Promise.resolve();
    dom.dispatchEvent(new Event("mouseleave"));
    expect(await pending).toBeNull();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("says what needs its context without asking Home Assistant", async () => {
    const { ask, subscribeMessage } = install(true, "jinja2");
    const tooltip = await ask("{{ trigger.to_state‸.state }}");
    expect(tooltip!.create().dom.textContent).toContain(
      "template_hover.context",
    );
    expect(subscribeMessage).not.toHaveBeenCalled();
  });

  it("shows nothing while switched off, or in another mode", async () => {
    expect(await install(false).ask("value: '{{ now‸() }}'")).toBeNull();
    expect(
      await install(true, "javascript").ask("value: '{{ now‸() }}'"),
    ).toBeNull();
  });
});
