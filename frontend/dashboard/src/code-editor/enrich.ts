/**
 * SPIKE (December 2026): what Spook adds to Home Assistant's code editor.
 *
 * - A Spook button in the toolbar of a template editor. For now it only
 *   says it works; later it starts an AI task.
 * - Entity IDs inside a template that do not exist, underlined.
 * - `states.light.kitchen.state` and `.attributes.name` flagged, with a
 *   button that rewrites them to `states('light.kitchen')` and
 *   `state_attr('light.kitchen', 'name')`. The object form errors while the
 *   entity is missing; the functions do not. Once replaced, Home
 *   Assistant's own hover shows the state, device and area of it.
 *
 * CodeMirror comes from the editor itself, never from Spook's bundle: a
 * second copy of `@codemirror/state` is refused by the first. Most of it is
 * reachable through the public view; `setDiagnostics` only through the
 * private `_loadedCodeMirror` of the editor.
 */
import type { HomeAssistant } from "@spook/shared/hass";

/* eslint-disable @typescript-eslint/no-explicit-any -- CodeMirror is Home
   Assistant's copy, and its types are not ours to import. */

interface Diagnostic {
  from: number;
  to: number;
  severity: "error" | "warning" | "info" | "hint";
  message: string;
  source?: string;
  /** Buttons in the tooltip of the diagnostic, CodeMirror's lint draws them. */
  actions?: {
    name: string;
    apply: (view: any, from: number, to: number) => void;
  }[];
}

interface CodeEditorElement extends HTMLElement {
  codemirror?: any;
  mode?: string;
  readOnly?: boolean;
  toolbarItems?: (Record<string, unknown> | string)[];
  _loadedCodeMirror?: any;
}

/** One entity ID found in a template, where it is and how it was written. */
interface Reference {
  from: number;
  to: number;
  entityId: string;
}

// Printed under every message of ours: people see where it came from.
const SOURCE = "👻 Spook";
const TOOLBAR_ID = "spook-ai";
const LINT_DELAY_IN_MS = 300;

// The ghost of Spook would be the icon; the star of AI tasks for the spike.
const TOOLBAR_ICON =
  "M19,1L17.74,3.75L15,5L17.74,6.26L19,9L20.25,6.26L23,5L20.25,3.75M9,4L6.5,9.5L1,12L6.5,14.5L9,20L11.5,14.5L17,12L11.5,9.5M19,15L17.74,17.74L15,19L17.74,20.25L19,23L20.25,20.25L23,19L20.25,17.74";

const JINJA_BLOCK = /\{\{[\s\S]*?(\}\}|$)|\{%[\s\S]*?(%\}|$)/g;
const QUOTED_ENTITY_ID = /(["'])([a-z0-9_]+)\.([a-z0-9_]+)\1/g;
const STATES_ATTRIBUTE = /\bstates\.([a-z0-9_]+)\.([a-z0-9_]+)\b/g;
// What a function says better: `.state`, or one attribute by its name.
const STATES_OBJECT_VALUE =
  /\bstates\.([a-z0-9_]+)\.([a-z0-9_]+)\.(?:(state)|attributes\.([a-z0-9_]+))(?![a-z0-9_])/g;

const enrichedViews = new WeakSet<object>();

function getHass(): HomeAssistant | undefined {
  return (document.querySelector("home-assistant") as any)?.hass;
}

/** Called after every update of every code editor: cheap when done before. */
export function enrich(editor: CodeEditorElement): void {
  try {
    enrichEditor(editor);
  } catch {
    // Something of Home Assistant's was not what Spook expected: the
    // editor stays Home Assistant's own.
  }
}

function enrichEditor(editor: CodeEditorElement): void {
  addToolbarButton(editor);

  const view = editor.codemirror;
  if (!view || enrichedViews.has(view) || editor.readOnly) {
    return;
  }
  enrichedViews.add(view);

  const codemirror = editor._loadedCodeMirror;
  if (typeof codemirror?.setDiagnostics !== "function") {
    return;
  }

  installLinter(editor, view, codemirror);
  addCompletionSource(view, codemirror);
}

// Completions ---------------------------------------------------------------

/**
 * Home Assistant hands CodeMirror its completion sources with `override`,
 * and a second `autocompletion({ override })` throws: "Config merge
 * conflict for field override". But the merged config holds Home
 * Assistant's array itself, and CodeMirror reads it again on every
 * request. So one more source goes into that array.
 *
 * The facet that holds the config is not exported either. Home
 * Assistant's own `autocompletion()` hands it over: it returns the
 * extensions it is made of, one of them `completionConfig.of(config)`,
 * which knows its facet.
 */
function addCompletionSource(view: any, codemirror: any): void {
  if (typeof codemirror.autocompletion !== "function") {
    return;
  }

  const providers: any[] = [codemirror.autocompletion({})].flat(Infinity);
  for (const provider of providers) {
    if (!provider?.facet) {
      continue;
    }
    const sources = view.state.facet(provider.facet)?.override;
    if (Array.isArray(sources) && !sources.includes(spookSnippets)) {
      sources.push(spookSnippets);
      return;
    }
  }
}

const SNIPPETS = [
  {
    label: "spook lights on in area",
    insert:
      "area_entities('kitchen') | select('match', 'light\\.') | select('is_state', 'on') | list",
  },
  {
    label: "spook unavailable entities",
    insert:
      "states | selectattr('state', 'in', ['unavailable', 'unknown']) | map(attribute='entity_id') | list",
  },
];

/** A proof only: two snippets, offered while typing `spook`. */
function spookSnippets(context: any) {
  const word = context.matchBefore(/spook[\w ]*/);
  if (!word) {
    return null;
  }
  return {
    from: word.from,
    options: SNIPPETS.map(({ label, insert }) => ({
      label,
      detail: SOURCE,
      type: "text",
      apply: insert,
    })),
  };
}

// The toolbar --------------------------------------------------------------

/**
 * `toolbarItems` is public. A page that sets its own, like the template
 * tool, can set them again on its next render, and the next update of the
 * editor puts the button back.
 */
function addToolbarButton(editor: CodeEditorElement): void {
  if (editor.mode !== "jinja2" || editor.readOnly) {
    return;
  }

  const items = editor.toolbarItems ?? [];
  if (
    items.some((item) => typeof item === "object" && item.id === TOOLBAR_ID)
  ) {
    return;
  }

  editor.toolbarItems = [
    {
      id: TOOLBAR_ID,
      label: "Spook: write this template with AI",
      path: TOOLBAR_ICON,
      action: (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
        startAiTask(editor);
      },
    },
    ...(items.length ? items : []),
  ];
}

/**
 * Not built yet. `ai_task.generate_data` answers only with a response, and
 * the frontend can call it like Home Assistant's own frontend does:
 * `callService("ai_task", "generate_data", task, undefined, true, true)`,
 * which resolves to `{ response: { conversation_id, data } }`. It is an
 * action every user may call, not only administrators.
 */
function startAiTask(editor: CodeEditorElement): void {
  const hass = getHass() as any;
  const hasAiTask = Boolean(hass?.services?.ai_task?.generate_data);
  const template = editor.codemirror?.state.doc.toString() ?? "";

  console.info("Spook: code editor button", { hasAiTask, template });
  editor.dispatchEvent(
    new CustomEvent("hass-notification", {
      bubbles: true,
      composed: true,
      detail: {
        message: hasAiTask
          ? `Spook was here. AI tasks are set up; this template has ${template.length} characters.`
          : "Spook was here. No AI task is set up in this Home Assistant.",
      },
    }),
  );
}

// Unknown entities ---------------------------------------------------------

function installLinter(
  editor: CodeEditorElement,
  view: any,
  codemirror: any,
): void {
  // Neither is exported by Home Assistant, both are public CodeMirror: the
  // view's class, and the class of the effect `scrollIntoView` makes.
  const EditorView = view.constructor;
  const StateEffect = EditorView.scrollIntoView(0).constructor;
  if (typeof StateEffect?.appendConfig?.of !== "function") {
    return;
  }

  // The effect `setDiagnostics` sends, to tell it apart from others. Its
  // first one, the way `@codemirror/lint` builds it.
  const setDiagnosticsType = codemirror.setDiagnostics(view.state, [])
    .effects?.[0]?.type;
  if (!setDiagnosticsType) {
    return;
  }

  // `setDiagnostics` replaces every diagnostic in the editor, and Home
  // Assistant sets its own for a YAML error (`setYamlError`). Whatever
  // somebody else sets is kept here, and sent along with ours. Each list
  // remembers the text its positions belong to.
  let othersDiagnostics: Diagnostic[] = [];
  let othersDoc = view.state.doc;
  let ours: Diagnostic[] = [];
  let oursDoc = view.state.doc;
  let sending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const send = () => {
    // A list about other text than the editor holds now waits for the
    // next round: its positions could point past the end.
    const doc = view.state.doc;
    const diagnostics = [
      ...(othersDoc === doc ? othersDiagnostics : []),
      ...(oursDoc === doc ? ours : []),
    ];
    sending = true;
    try {
      view.dispatch(codemirror.setDiagnostics(view.state, diagnostics));
    } finally {
      sending = false;
    }
  };

  const lint = () => {
    timer = undefined;
    if (!view.dom.isConnected) {
      return;
    }
    const hass = getHass();
    if (!hass || (editor.mode !== "jinja2" && editor.mode !== "yaml")) {
      return;
    }
    const text = view.state.doc.toString();
    const next = [
      ...unknownEntityDiagnostics(text, hass),
      ...statesObjectHints(text, knownDomains(hass)),
    ];
    if (!next.length && !ours.length) {
      return;
    }
    ours = next;
    oursDoc = view.state.doc;
    send();
  };

  const schedule = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    timer = setTimeout(lint, LINT_DELAY_IN_MS);
  };

  const listener = EditorView.updateListener.of((update: any) => {
    if (update.docChanged) {
      // Both lists are copies, so they move with the text like the ones
      // CodeMirror holds. Only a list of the text before this change:
      // Home Assistant sets its YAML error from inside the update of the
      // change, so this listener can hear that one first, already about
      // the new text.
      if (othersDoc === update.startState.doc) {
        othersDiagnostics = mapDiagnostics(othersDiagnostics, update.changes);
        othersDoc = update.state.doc;
      }
      if (oursDoc === update.startState.doc) {
        ours = mapDiagnostics(ours, update.changes);
        oursDoc = update.state.doc;
      }
      schedule();
    }
    if (sending) {
      return;
    }
    for (const transaction of update.transactions) {
      for (const effect of transaction.effects) {
        if (effect.is(setDiagnosticsType) && isDiagnosticList(effect.value)) {
          othersDiagnostics = effect.value.filter(
            (diagnostic: Diagnostic) => diagnostic.source !== SOURCE,
          );
          othersDoc = update.state.doc;
          if (ours.length) {
            // Not from inside an update: CodeMirror refuses that.
            queueMicrotask(send);
          }
        }
      }
    }
  });

  view.dispatch({
    effects: StateEffect.appendConfig.of(listener),
  });
  schedule();
}

function mapDiagnostics(diagnostics: Diagnostic[], changes: any): Diagnostic[] {
  return diagnostics.map((diagnostic) => {
    const from = changes.mapPos(diagnostic.from, 1);
    return {
      ...diagnostic,
      from,
      to: Math.max(from, changes.mapPos(diagnostic.to, -1)),
    };
  });
}

function isDiagnosticList(value: unknown): value is Diagnostic[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        typeof item.from === "number" &&
        typeof item.to === "number" &&
        typeof item.message === "string" &&
        typeof item.severity === "string",
    )
  );
}

/** The entity IDs inside `{{ }}` and `{% %}`, of a domain this home knows. */
export function findReferences(
  text: string,
  knownDomains: Set<string>,
): Reference[] {
  const references: Reference[] = [];

  for (const block of text.matchAll(JINJA_BLOCK)) {
    const blockStart = block.index ?? 0;

    for (const match of block[0].matchAll(QUOTED_ENTITY_ID)) {
      if (!knownDomains.has(match[2])) {
        continue;
      }
      const from = blockStart + (match.index ?? 0) + 1;
      const entityId = `${match[2]}.${match[3]}`;
      references.push({
        from,
        to: from + entityId.length,
        entityId,
      });
    }

    for (const match of block[0].matchAll(STATES_ATTRIBUTE)) {
      if (!knownDomains.has(match[1])) {
        continue;
      }
      const entityId = `${match[1]}.${match[2]}`;
      const to = blockStart + (match.index ?? 0) + match[0].length;
      references.push({
        from: to - entityId.length,
        to,
        entityId,
      });
    }
  }

  return references;
}

/**
 * A domain counts when something of it runs here: an entity, or an action.
 * That keeps `trigger.to_state` and `value.attributes` out, and a typo in
 * an object ID in.
 */
function knownDomains(hass: HomeAssistant): Set<string> {
  const domains = new Set<string>();
  for (const entityId of Object.keys(hass.states)) {
    domains.add(entityId.split(".", 1)[0]);
  }
  for (const domain of Object.keys((hass as any).services ?? {})) {
    domains.add(domain);
  }
  return domains;
}

export function unknownEntityDiagnostics(
  text: string,
  hass: HomeAssistant,
): Diagnostic[] {
  return findReferences(text, knownDomains(hass))
    .filter((reference) => !(reference.entityId in hass.states))
    .map((reference) => ({
      from: reference.from,
      to: reference.to,
      severity: "warning",
      source: SOURCE,
      message: `No entity ${reference.entityId} in this Home Assistant.`,
    }));
}

/**
 * `states.light.kitchen.state` errors while the entity does not exist, at
 * startup for one; `states('light.kitchen')` says `unknown`. Home
 * Assistant's documentation asks for the functions. Only the two forms a
 * function replaces one to one: the rest of the object, like
 * `.last_changed`, has no function.
 */
export function statesObjectHints(
  text: string,
  knownDomains: Set<string>,
): Diagnostic[] {
  const hints: Diagnostic[] = [];

  for (const block of text.matchAll(JINJA_BLOCK)) {
    const blockStart = block.index ?? 0;

    for (const match of block[0].matchAll(STATES_OBJECT_VALUE)) {
      const [written, domain, objectId, state, attribute] = match;
      if (!knownDomains.has(domain)) {
        continue;
      }

      const entityId = `${domain}.${objectId}`;
      const replacement = state
        ? `states('${entityId}')`
        : `state_attr('${entityId}', '${attribute}')`;
      const from = blockStart + (match.index ?? 0);

      hints.push({
        from,
        to: from + written.length,
        severity: "info",
        source: SOURCE,
        message: `Use ${replacement}: it does not fail while ${entityId} is missing.`,
        actions: [
          {
            name: "Replace",
            apply: (view, actionFrom, actionTo) =>
              view.dispatch({
                changes: {
                  from: actionFrom,
                  to: actionTo,
                  insert: replacement,
                },
              }),
          },
        ],
      });
    }
  }

  return hints;
}
