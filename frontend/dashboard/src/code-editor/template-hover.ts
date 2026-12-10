/**
 * A hover over `{{ ... }}` that shows what Home Assistant renders for it
 * right now. The expression alone, never the whole text.
 *
 * Rendered by Home Assistant's own `render_template`, the command its
 * template tool uses. That one is a subscription that renders again on
 * every change. Spook takes the first answer and unsubscribes right away:
 * one render per hover, never a live one left open.
 *
 * A wrong value is worse than none. An expression that reads something its
 * place fills in when it runs, like `trigger`, `this`, a `{% set %}` around
 * it or a field of a script, renders as something else here. So it renders
 * strict: a name Home Assistant does not know is an error, never an empty
 * string. That error, and a name the text defines itself, says the
 * expression needs its context instead of a value.
 *
 * Where a template sits, and how YAML quotes it, is what `states-hints.ts`
 * and `state-values.ts` know. The hover is a `hoverTooltip` next to Home
 * Assistant's, the way the one of `action-help.ts` is.
 */
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import { CODE, element, SECONDARY } from "./action-help";
import {
  inYamlComment,
  isName,
  isSymbol,
  jinjaCharacters,
  tokenize,
  type Token,
} from "./state-values";
import {
  JINJA_BLOCK,
  ownDefinition,
  ownYamlVariable,
  RAW_BLOCK,
  yamlQuoteAt,
} from "./states-hints";

/* eslint-disable @typescript-eslint/no-explicit-any -- CodeMirror is Home
   Assistant's copy, and its types are not ours to import. */

const HOVER_DELAY_IN_MS = 300;

// Home Assistant stops a render that takes longer than this, and says so.
// The same the template tool of its frontend asks for.
const RENDER_TIMEOUT_IN_S = 3;

// Spook stops waiting a little later: a connection that went says nothing.
const ANSWER_TIMEOUT_IN_MS = 5000;

// CodeMirror asks again after every update of the editor while a hover
// waits, and when the tooltip closed. Within this, the same expression is
// not rendered again.
const REUSE_IN_MS = 2000;

// Longer output is cut here, with a marker.
const MAX_LENGTH = 500;

// Names only the place a template runs fills in. Strict rendering says the
// same, but these need no question to Home Assistant.
const CONTEXT_NAMES = new Set([
  "trigger",
  "this",
  "repeat",
  "wait",
  "variables",
  "loop",
  "caller",
  "value",
  "value_json",
]);

// Jinja's own words, no names of anything.
const KEYWORDS = new Set([
  "and",
  "or",
  "not",
  "in",
  "is",
  "if",
  "else",
  "true",
  "false",
  "none",
  "True",
  "False",
  "None",
]);

/** An expression at a place, and what it is to Home Assistant. */
export interface Expression {
  from: number;
  to: number;
  /** The expression as Jinja reads it, with YAML's escapes undone. */
  template: string;
  /** A name it reads that only its place fills in, if it reads one. */
  needs?: string;
}

/** What Home Assistant rendered, or why it did not. */
export type Rendered =
  | { kind: "value"; value: unknown }
  | { kind: "error"; message: string }
  | { kind: "context"; name: string };

/** What `render_template` sends back: a result, or an error of a render. */
interface RenderMessage {
  result?: unknown;
  error?: unknown;
  level?: string;
}

type Connection = Pick<HomeAssistant["connection"], "subscribeMessage">;

interface CodeEditorElement extends HTMLElement {
  mode?: string;
}

export interface TemplateHoverOptions {
  /** Whether the user has Spook in the code editor. */
  on: () => boolean;
  hass: () => HomeAssistant | undefined;
  /** Spook's own strings. */
  strings: () => Promise<LocalizeFunc>;
  stringKey: (key: string) => string;
  source: string;
}

/**
 * The names an expression reads that are not Home Assistant's to fill: not
 * an attribute after a `.`, a filter after `|`, a test after `is`, or the
 * name of an argument like `default=`.
 */
export function freeNames(tokens: Token[]): Set<string> {
  const names = new Set<string>();

  tokens.forEach((token, at) => {
    if (token.kind !== "name" || KEYWORDS.has(token.value)) {
      return;
    }

    const before = tokens[at - 1];
    if (
      isSymbol(before, ".") ||
      isSymbol(before, "|") ||
      isName(before, "is") ||
      (isName(before, "not") && isName(tokens[at - 2], "is")) ||
      isSymbol(tokens[at + 1], "=")
    ) {
      return;
    }
    names.add(token.value);
  });

  return names;
}

/**
 * Whether the tokens of a block are one whole expression: its strings
 * closed, its brackets too, and its `}}` the end.
 */
function wholeExpression(tokens: Token[]): boolean {
  if (!isSymbol(tokens[tokens.length - 1], "}}")) {
    return false;
  }

  let depth = 0;
  for (const token of tokens.slice(1, -1)) {
    if (token.kind === "string" && !token.closed) {
      return false;
    }
    if (token.kind === "symbol" && "([{".includes(token.value)) {
      depth++;
    } else if (token.kind === "symbol" && ")]}".includes(token.value)) {
      depth--;
    }
    if (depth < 0) {
      return false;
    }
  }
  return depth === 0;
}

/**
 * Whether the text makes a name its own: what `ownDefinition` knows, a
 * block `{% set name %}`, and an import. In YAML, a key with that name too:
 * it can be a variable or a field of a script.
 */
function definedInText(text: string, name: string, yaml: boolean): boolean {
  const imported = new RegExp(
    String.raw`\{%[-+]?\s*(?:set\s+${name}\s*(?:\|[^%]*)?[-+]?%\}|from\s[^%]*\bimport\s[^%]*\b${name}\b|import\s[^%]*\bas\s+${name}\b)`,
  );
  // A key in any form YAML has: in a block or a flow mapping, plain or
  // quoted, like `variables: {now: 5}` or `"now": 5`.
  const yamlKey = new RegExp(
    String.raw`(?:^|[\s{,])(?:(["'])${name}\1\s*:|${name}\s*:(?=[\s,}\]]|$))`,
    "m",
  );
  // The response of an action is a variable too, named by a value.
  const response = new RegExp(
    String.raw`^\s*(?:-\s+)?response_variable\s*:\s*(["']?)${name}\1\s*(?:#.*)?$`,
    "m",
  );
  return (
    ownDefinition(name).test(text) ||
    imported.test(text) ||
    (yaml &&
      (ownYamlVariable(name).test(text) ||
        yamlKey.test(text) ||
        response.test(text)))
  );
}

/**
 * The expression `{{ ... }}` a place sits in, if it sits in one Spook can
 * render. `yaml` when the text is YAML with templates in it, rather than
 * one template. Nothing in a comment, in `{% raw %}`, or in one still
 * being typed.
 */
export function expressionAt(
  text: string,
  position: number,
  yaml: boolean,
): Expression | undefined {
  // Comments and the text of `{% raw %}` are blanked, keeping every
  // position: a template in there is no template.
  const code = text.replace(RAW_BLOCK, (raw) => " ".repeat(raw.length));

  for (const block of code.matchAll(JINJA_BLOCK)) {
    const from = block.index ?? 0;
    const to = from + block[0].length;
    if (position < from || position > to) {
      continue;
    }

    // A statement, one not closed yet, or one with a comment inside it.
    if (
      !block[0].startsWith("{{") ||
      !block[0].endsWith("}}") ||
      text.slice(from, to) !== block[0]
    ) {
      return undefined;
    }

    const yamlQuote = yaml ? yamlQuoteAt(text, from) : undefined;
    if (yaml && inYamlComment(text, from, yamlQuote)) {
      return undefined;
    }

    const characters = jinjaCharacters(block[0], from, yamlQuote);
    if (!characters) {
      return undefined;
    }

    // The block ends at the first `}}`, which can be in a string or close
    // a dictionary, like `{{ "}}" }}`. Then this is not the expression.
    const tokens = tokenize(characters);
    if (!wholeExpression(tokens)) {
      return undefined;
    }

    // A string over more lines: YAML may fold its line break into a space,
    // and what Jinja gets is then not what is written here.
    if (
      yaml &&
      tokens.some(
        (token) => token.kind === "string" && token.value.includes("\n"),
      )
    ) {
      return undefined;
    }

    // What a comment or `{% raw %}` says defines nothing.
    const names = freeNames(tokens);
    const needs = [...names].find(
      (name) => CONTEXT_NAMES.has(name) || definedInText(code, name, yaml),
    );
    return {
      from,
      to,
      template: characters.map(({ character }) => character).join(""),
      needs,
    };
  }

  return undefined;
}

/** An error of a render, or the name it needs from its place. */
function errorOf(message: string): Rendered {
  const undefinedName = /^UndefinedError: '(\w+)' is undefined$/.exec(message);
  return undefinedName
    ? { kind: "context", name: undefinedName[1] }
    : { kind: "error", message };
}

/**
 * What one message of the subscription says. A warning is no answer: the
 * render goes on, and its result comes after it.
 */
function readMessage(message: RenderMessage): Rendered | undefined {
  if (typeof message?.error === "string") {
    return message.level === "WARNING" ? undefined : errorOf(message.error);
  }
  return message && "result" in message
    ? { kind: "value", value: message.result }
    : undefined;
}

/**
 * Renders an expression once, strict, and stops the subscription right
 * after the first answer. Undefined when there is nothing to show: no
 * answer in time, the hover went, or Home Assistant refused, like for a
 * user who may not.
 */
export function renderOnce(
  connection: Connection,
  template: string,
  signal: AbortSignal,
  timeout = ANSWER_TIMEOUT_IN_MS,
): Promise<Rendered | undefined> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(undefined);
      return;
    }

    let settled = false;
    let unsubscribe: (() => Promise<void>) | undefined;
    const stop = (stopping: () => Promise<void>) => {
      stopping().catch(() => {
        // The connection went: so did the subscription.
      });
    };

    const finish = (rendered: Rendered | undefined) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (unsubscribe) {
        stop(unsubscribe);
      }
      resolve(rendered);
    };

    const abort = () => finish(undefined);
    signal.addEventListener("abort", abort);
    const timer = setTimeout(abort, timeout);

    let subscription: Promise<() => Promise<void>>;
    try {
      subscription = connection.subscribeMessage<RenderMessage>(
        (message) => {
          const rendered = readMessage(message);
          if (rendered) {
            finish(rendered);
          }
        },
        {
          type: "render_template",
          template,
          strict: true,
          report_errors: true,
          timeout: RENDER_TIMEOUT_IN_S,
        },
        // A render after a reconnect would be one nobody waits for.
        { resubscribe: false },
      );
    } catch {
      finish(undefined);
      return;
    }

    subscription.then(
      (stopping) => {
        // An answer can come before the subscription is confirmed: an
        // error of the first render does.
        if (settled) {
          stop(stopping);
        } else {
          unsubscribe = stopping;
        }
      },
      (error: { code?: unknown; message?: unknown } | undefined) => {
        // Only an error of the template itself is shown. Anything else,
        // like `unauthorized`, is nothing to say about the expression.
        finish(
          error?.code === "template_error" && typeof error.message === "string"
            ? errorOf(error.message)
            : undefined,
        );
      },
    );
  });
}

/** A value as text: text as it is, anything else the way JSON writes it. */
export function valueText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  return JSON.stringify(value) ?? String(value);
}

/** The card of a hover: the value, or why there is none. */
export function renderedCard(
  rendered: Rendered,
  translate: LocalizeFunc,
  stringKey: (key: string) => string,
  source: string,
): HTMLElement {
  const card = element(
    "div",
    "display: grid; gap: 4px; padding: 6px 10px; max-width: 480px; line-height: 1.5; white-space: normal;",
  );
  card.className = "spook-template-hover";
  const line = (key: string, values?: Record<string, string | number>) =>
    element(
      "div",
      `${SECONDARY} font-size: 0.9em;`,
      translate(stringKey(`template_hover.${key}`), values),
    );

  if (rendered.kind === "context") {
    card.append(line("context", { name: rendered.name }));
  } else if (rendered.kind === "error") {
    // Its first line is enough: the rest is where Jinja was.
    const [message] = rendered.message.split("\n", 1);
    card.append(
      line("error", {
        error:
          message.length > MAX_LENGTH
            ? `${message.slice(0, MAX_LENGTH)}…`
            : message,
      }),
    );
  } else {
    const text = valueText(rendered.value);
    if (!text.trim()) {
      card.append(line("blank"));
    } else {
      card.append(line("now"));
      // Text, never HTML: `textContent` shows it as it is.
      card.append(
        element(
          "div",
          `${CODE} white-space: pre-wrap; overflow-wrap: anywhere; max-height: 240px; overflow: auto;`,
          text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}…` : text,
        ),
      );
      if (text.length > MAX_LENGTH) {
        card.append(line("shortened", { count: text.length }));
      }
    }
  }

  card.append(element("div", `${SECONDARY} font-size: 0.8em;`, source));
  return card;
}

/**
 * Adds the hover to an editor. It asks, every time, whether the switch is
 * on and the editor holds YAML or a template.
 */
export function installTemplateHover(
  editor: CodeEditorElement,
  view: any,
  codemirror: any,
  options: TemplateHoverOptions,
): void {
  // The render of the last hover. CodeMirror asks again while it waits:
  // the same expression shares it, another stops it.
  let last:
    | {
        template: string;
        rendered: Promise<Rendered | undefined>;
        controller: AbortController;
        settledAt?: number;
      }
    | undefined;

  const render = (
    connection: Connection,
    template: string,
  ): Promise<Rendered | undefined> => {
    if (
      last?.template === template &&
      !last.controller.signal.aborted &&
      (last.settledAt === undefined ||
        Date.now() - last.settledAt < REUSE_IN_MS)
    ) {
      return last.rendered;
    }

    last?.controller.abort();
    const controller = new AbortController();
    const current = {
      template,
      controller,
      rendered: renderOnce(connection, template, controller.signal),
      settledAt: undefined as number | undefined,
    };
    current.rendered.then(() => {
      current.settledAt = Date.now();
    });
    last = current;
    return current.rendered;
  };

  // A render still on its way that nobody looks at any more is stopped.
  const stopPending = () => {
    if (last && last.settledAt === undefined) {
      last.controller.abort();
    }
  };

  // The mouse left the editor.
  view.dom?.addEventListener?.("mouseleave", stopPending);

  const hover = async (hoverView: any, position: number) => {
    try {
      const hass = options.hass();
      const yaml = editor.mode === "yaml";
      if (
        !options.on() ||
        !hass?.connection ||
        (!yaml && editor.mode !== "jinja2")
      ) {
        return null;
      }

      const found = expressionAt(
        hoverView.state.doc.toString(),
        position,
        yaml,
      );
      // The mouse rests somewhere else now: away from the expression it
      // waited on, or on one that renders nothing.
      if (!found || found.needs) {
        stopPending();
      }
      if (!found) {
        return null;
      }

      const rendered: Rendered | undefined = found.needs
        ? { kind: "context", name: found.needs }
        : await render(hass.connection, found.template);
      // Untranslated, nothing: no strings, no card.
      const translate = rendered && (await options.strings());
      if (!rendered || !translate || !options.on()) {
        return null;
      }

      return {
        pos: found.from,
        end: found.to,
        above: true,
        create: () => ({
          dom: renderedCard(
            rendered,
            translate,
            options.stringKey,
            options.source,
          ),
        }),
      };
    } catch {
      return null;
    }
  };

  // `StateEffect` is not exported: the class of the effect `scrollIntoView`
  // makes, like the linter does.
  const StateEffect = view.constructor?.scrollIntoView?.(0)?.constructor;
  if (
    typeof codemirror.hoverTooltip === "function" &&
    typeof StateEffect?.appendConfig?.of === "function"
  ) {
    view.dispatch({
      effects: StateEffect.appendConfig.of(
        codemirror.hoverTooltip(hover, { hoverTime: HOVER_DELAY_IN_MS }),
      ),
    });
  }
}
