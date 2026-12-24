/**
 * What Spook adds to Home Assistant's code editor. Loaded on the first
 * editor of a page, and called after every update of every editor.
 *
 * Fourteen things. `states.light.kitchen.state` flagged, with a button that
 * rewrites it to `states('light.kitchen')`: see `states-hints.ts`. What
 * Spook's template repairs would say about the text, asked of Home
 * Assistant: see `template-checks.ts`, with a Replace button on the ones
 * that come with a certain replacement: see `quick-fixes.ts`. A Format
 * button on the toolbar of an editor that holds a template: see
 * `format-button.ts`. And a Problems
 * button that opens the list of them all: see `problems-button.ts`. And
 * the colours of another theme, or of light or dark, when the user picked
 * those for the code editor: see `theme.ts`. And in YAML, the names of
 * actions, their fields and values, with a hover that explains them: see
 * `action-help.ts`. And in a template, the values a state or an attribute
 * of an entity can have, where one is compared: see `state-values.ts`.
 * And a hover over `{{ ... }}` that shows what it renders right now: see
 * `template-hover.ts`. And Ctrl select (Cmd on macOS) on an entity or a
 * script to open it, with a hover that says where X-ray finds an entity
 * used: see `navigate.ts`. And in a template of an automation or a
 * script, the fields of `trigger`, `this`, `repeat` and `wait`, and the
 * variables in scope, read from the draft: see `variables.ts`. And the
 * name of an entity, an area, a device, a floor or a label, quietly after
 * its ID: see `inlay-hints.ts`.
 * And a small preview before an icon or a colour, with Home Assistant's
 * colour picker behind a swatch: see `previews.ts` and `color-picker.ts`.
 * And in the YAML mode of the automation editor, a flash on the lines of
 * a trigger that fires, and a check or a cross in the gutter on the
 * first line of a condition: see `live-triggers.ts`. The flash in a
 * read-only editor too; the marks only where the lint column gives them
 * room, which a read-only editor does not have. And on a saved document
 * and in the template tool, a button to open it in VS Code: see
 * `vscode-button.ts`.
 *
 * CodeMirror comes from the editor itself, never from Spook's bundle: a
 * second copy of `@codemirror/state` is refused by the first. Most of it is
 * reachable through the public view; `setDiagnostics` only through the
 * private `_loadedCodeMirror` of the editor. Every name of Home Assistant's
 * is checked before it is used. One missing, and the editor stays Home
 * Assistant's own.
 *
 * Each user can switch it off for themselves, on Spook's Settings page,
 * and the parts of it that show up by themselves one by one: see
 * `@spook/shared/user-data`. A flip shows in every open editor at once.
 */
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import {
  CODE_EDITOR_PARTS,
  type CodeEditorPart,
  codeEditorMode,
  codeEditorOn,
  codeEditorPartOn,
  codeEditorTheme,
  type SpookUserData,
  subscribeSpookUserData,
} from "@spook/shared/user-data";
import { installActionHelp } from "./action-help";
import { keepFormatButton } from "./format-button";
import { type HintKind, installInlayHints } from "./inlay-hints";
import { followLabels } from "./labels";
import { installLiveTriggers } from "./live-triggers";
import { installNavigate } from "./navigate";
import { installPreviews, type PreviewKind } from "./previews";
import { keepProblemsButton } from "./problems-button";
import { fitsAt, type QuickFix, quickFix } from "./quick-fixes";
import { installStateValues } from "./state-values";
import { installTemplateHover } from "./template-hover";
import { findStatesHints, knownDomains } from "./states-hints";
import {
  askChecks,
  checkContext,
  checkMessages,
  NOT_LOADED,
} from "./template-checks";
import { applyEditorStyles, editorThemeStyles } from "./theme";
import { installVariables } from "./variables";
import { keepVSCodeButton } from "./vscode-button";

/* eslint-disable @typescript-eslint/no-explicit-any -- CodeMirror is Home
   Assistant's copy, and its types are not ours to import. */

export interface Diagnostic {
  from: number;
  to: number;
  severity: "error" | "warning" | "info" | "hint";
  message: string;
  source?: string;
  /** Buttons in the tooltip of the diagnostic. CodeMirror draws them. */
  actions?: {
    name: string;
    apply: (view: any, from: number, to: number) => void;
  }[];
}

export interface CodeEditorElement extends HTMLElement {
  codemirror?: any;
  mode?: string;
  readOnly?: boolean;
  _loadedCodeMirror?: any;
}

// Under every message of Spook's, so people see where it came from. Always
// with the ghost.
export const SOURCE = "👻 Spook";

const LINT_DELAY_IN_MS = 300;

// While Spook reloads it answers nothing: the same text is asked again a
// few times, a while apart. Typing asks anew anyway.
const RELOAD_TRIES = 5;
const RELOAD_WAIT_IN_MS = 2000;

// The full key of a string, written out rather than taken from
// `@spook/shared/localize`: the bundle has that one, and sharing it would
// put a third file on every page.
const stringKey = (key: string) =>
  `component.spook.config_panel.code_editor.${key}`;

const enrichedViews = new WeakSet<object>();
const liveViews = new WeakSet<object>();

// What redraws the inlay hints, the previews and the live triggers of each
// enriched view, when Home Assistant may have changed a name, or a set of
// icons came along: see `inlay-hints.ts`, `previews.ts` and
// `live-triggers.ts`.
const decorationRefreshers = new WeakMap<object, (() => void)[]>();

// How many diagnostics each enriched view holds, everybody's: read from
// CodeMirror's lint field, found once the view is enriched.
const problemCounters = new WeakMap<object, () => number>();

// Whether the user has Spook in the code editor: unknown until Home
// Assistant answers, and nothing is said before that.
let switchedOn: boolean | undefined;
let userData: SpookUserData = {};
let followingSwitch = false;
let strings: Promise<LocalizeFunc> | undefined;

// The switches as one text, to tell whether any of them flipped.
let switchesSeen: string | undefined;

// What every enriched editor does when a switch flips. Held weakly: the
// editor holds its own, and a closed editor takes it along when it goes.
const switchListeners = new Set<WeakRef<() => void>>();

// The switch of each kind of name behind an ID, and of each preview.
const HINT_PARTS: Readonly<Record<HintKind, CodeEditorPart>> = {
  entity: "entity_names",
  area: "area_names",
  device: "device_names",
  floor: "floor_names",
  label: "label_names",
};
const PREVIEW_PARTS: Readonly<Record<PreviewKind, CodeEditorPart>> = {
  icon: "icon_previews",
  color: "color_previews",
};

/** Whether this part of Spook's help is on: never while all of it is off. */
const partOn = (part: CodeEditorPart): boolean =>
  switchedOn === true && codeEditorPartOn(userData, part);

/** The kinds of a list of switches that are on. */
const kindsOn = <Kind extends string>(
  parts: Readonly<Record<Kind, CodeEditorPart>>,
): Set<Kind> =>
  new Set((Object.keys(parts) as Kind[]).filter((kind) => partOn(parts[kind])));

// Every editor that has been coloured, read-only ones too, to colour again
// when the settings change. Held weakly, like the listeners.
const themedEditors = new Set<WeakRef<CodeEditorElement>>();
const themed = new WeakSet<CodeEditorElement>();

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

  try {
    enrichLive(editor);
  } catch {
    // The same: no live triggers and conditions.
  }

  try {
    keepTheme(editor);
  } catch {
    // The same: the editor keeps the colours of the page.
  }

  for (const refresh of decorationRefreshers.get(editor.codemirror) ?? []) {
    try {
      refresh();
    } catch {
      // The hints or the previews stay as they are drawn.
    }
  }

  // After the update, not inside it: the toolbar is a property of the
  // editor, and setting one starts the next update.
  if (enrichedViews.has(editor.codemirror)) {
    queueMicrotask(() => keepButtons(editor));
  }
}

/** Keeps the buttons as the editor and the switch of the user say. */
function keepButtons(editor: CodeEditorElement): void {
  const hass = getHass();
  if (!hass || switchedOn === undefined) {
    return;
  }

  const show = switchedOn;
  const localize = () => loadStrings(hass);
  const countProblems = () => problemCounters.get(editor.codemirror)?.() ?? 0;

  // One after the other, so the buttons land on the toolbar in the same order
  // on every editor: Format, Problems, then VS Code. The switch is read again once
  // Format is done: it can have flipped while Format loaded, and Problems
  // would put back what a newer round took off.
  keepFormatButton(editor, show, hass, localize)
    .catch(() => {
      // No icon, or no strings: no Format button then.
    })
    .then(() =>
      keepProblemsButton(editor, switchedOn === true, countProblems, localize),
    )
    .catch(() => {
      // No icon, or no strings: no Problems button then.
    })
    .then(() => keepVSCodeButton(editor, switchedOn === true, hass, localize))
    .catch(() => {
      // No strings: no VS Code button then.
    });
}

/**
 * Colours the editor as the user picked, or takes Spook's colours off it
 * again. Asked on every update: Home Assistant does not say when its theme
 * changes, and an update finds that out cheaply.
 */
function keepTheme(editor: CodeEditorElement): void {
  const hass = getHass();
  if (!hass) {
    return;
  }

  followSwitch(hass);
  if (!themed.has(editor)) {
    themed.add(editor);
    themedEditors.add(new WeakRef(editor));
  }

  // Nothing before Home Assistant answered, and nothing while switched off.
  const styles =
    switchedOn && hass.themes
      ? editorThemeStyles(
          hass.themes,
          codeEditorTheme(userData),
          codeEditorMode(userData),
        )
      : undefined;
  applyEditorStyles(editor, styles);
}

/** Colours every editor again, after a change of the settings or system. */
function keepThemes(): void {
  for (const reference of themedEditors) {
    const editor = reference.deref();
    if (!editor) {
      themedEditors.delete(reference);
      continue;
    }

    try {
      keepTheme(editor);
    } catch {
      // That editor keeps the colours it has; the next one is coloured.
    }
  }
}

function enrichEditor(editor: CodeEditorElement): void {
  const view = editor.codemirror;
  if (!view || enrichedViews.has(view) || editor.readOnly) {
    return;
  }

  const codemirror = editor._loadedCodeMirror;
  const hass = getHass();
  if (typeof codemirror?.setDiagnostics !== "function" || !hass) {
    return;
  }

  enrichedViews.add(view);
  followSwitch(hass);
  installLinter(editor, view, codemirror);
  installActionHelp(editor, view, codemirror, {
    on: () => switchedOn === true,
    hass: getHass,
    strings: () => loadStrings(getHass() ?? hass),
    stringKey,
    source: SOURCE,
  });
  installStateValues(editor, view, codemirror, {
    on: () => switchedOn === true,
    hass: getHass,
    source: SOURCE,
  });
  installTemplateHover(editor, view, codemirror, {
    on: () => switchedOn === true,
    hass: getHass,
    strings: () => loadStrings(getHass() ?? hass),
    stringKey,
    source: SOURCE,
  });
  installNavigate(editor, view, codemirror, {
    on: () => switchedOn === true,
    hass: getHass,
    strings: () => loadStrings(getHass() ?? hass),
    stringKey,
    source: SOURCE,
  });
  installVariables(editor, view, codemirror, {
    on: () => switchedOn === true,
    strings: () => loadStrings(getHass() ?? hass),
    stringKey,
    source: SOURCE,
  });

  const refreshers = [
    installInlayHints(editor, view, codemirror, {
      kinds: () => kindsOn(HINT_PARTS),
      hass: getHass,
      labels: () => followLabels(getHass() ?? hass, notifySwitchListeners),
    }),
    installPreviews(editor, view, codemirror, {
      kinds: () => kindsOn(PREVIEW_PARTS),
      hass: getHass,
      strings: () => loadStrings(getHass() ?? hass),
      stringKey,
    }),
  ].filter((refresh) => refresh !== undefined);
  keepRefreshing(view, refreshers);
}

/**
 * The live triggers and conditions, on their own: Home Assistant shows
 * them in an automation it cannot edit too, and Spook's other additions
 * stay out of a read-only editor.
 */
function enrichLive(editor: CodeEditorElement): void {
  const view = editor.codemirror;
  if (!view || liveViews.has(view)) {
    return;
  }

  const codemirror = editor._loadedCodeMirror;
  const hass = getHass();
  if (typeof codemirror?.setDiagnostics !== "function" || !hass) {
    return;
  }

  liveViews.add(view);
  followSwitch(hass);
  const refresh = installLiveTriggers(editor, view, codemirror, {
    on: () => partOn("live_triggers"),
    hass: getHass,
    strings: () => loadStrings(getHass() ?? hass),
    stringKey,
  });
  keepRefreshing(view, refresh ? [refresh] : []);
}

/** Redraws these after every update of the editor, and when the switch flips. */
function keepRefreshing(view: object, refreshers: (() => void)[]): void {
  decorationRefreshers.set(view, [
    ...(decorationRefreshers.get(view) ?? []),
    ...refreshers,
  ]);
  for (const refresh of refreshers) {
    switchListeners.add(new WeakRef(refresh));
  }
}

/** Spook's strings, loaded once a page. A failed load is tried again. */
function loadStrings(hass: HomeAssistant): Promise<LocalizeFunc> {
  strings ??= hass
    .loadBackendTranslation("config_panel", "spook")
    .catch((error: unknown) => {
      strings = undefined;
      throw error;
    });
  return strings;
}

/** Tells every enriched editor that a switch flipped, or the labels came. */
function notifySwitchListeners(): void {
  for (const reference of switchListeners) {
    const listener = reference.deref();
    if (listener) {
      listener();
    } else {
      switchListeners.delete(reference);
    }
  }
}

/** Follows the switches of the user, once a page. */
function followSwitch(hass: HomeAssistant): void {
  if (followingSwitch) {
    return;
  }
  followingSwitch = true;

  const flip = (data: SpookUserData) => {
    userData = data;
    switchedOn = codeEditorOn(data);
    const switches = [
      switchedOn,
      ...CODE_EDITOR_PARTS.map((part) => codeEditorPartOn(data, part)),
    ].join(" ");
    if (switches === switchesSeen) {
      return;
    }
    switchesSeen = switches;
    notifySwitchListeners();
  };

  subscribeSpookUserData(hass, (data) => {
    flip(data);
    keepThemes();
  }).catch(() => {
    // A Home Assistant without the store, or a connection that went:
    // every switch is on by default.
    flip({});
    keepThemes();
  });

  // Home Assistant follows light and dark of the system by itself, and a
  // theme of the editor with both looks goes along. Once Home Assistant
  // has: its listener came first, and runs before this one.
  window
    .matchMedia?.("(prefers-color-scheme: dark)")
    ?.addEventListener?.("change", () => setTimeout(keepThemes));
}

/**
 * Keeps Spook's diagnostics in the editor up to date, next to whatever
 * somebody else sets there.
 */
function installLinter(
  editor: CodeEditorElement,
  view: any,
  codemirror: any,
): void {
  // Neither is exported by Home Assistant, both are public CodeMirror: the
  // view's class, and the class of the effect `scrollIntoView` makes.
  const EditorView = view.constructor;
  const StateEffect = EditorView?.scrollIntoView?.(0)?.constructor;
  if (
    typeof EditorView?.updateListener?.of !== "function" ||
    typeof StateEffect?.appendConfig?.of !== "function"
  ) {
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
  // somebody else sets is kept here, and sent along with Spook's. Each list
  // remembers the text its positions belong to.
  const lintField = findLintField(codemirror, view, StateEffect);
  let others = heldDiagnostics(view.state, lintField).filter(
    (diagnostic) => diagnostic.source !== SOURCE,
  );
  let othersDoc = view.state.doc;
  let ours: Diagnostic[] = [];
  let oursDoc = view.state.doc;
  let sending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // How often this text was asked again while Spook reloaded.
  let reloadTries = 0;
  // Which round of linting is the latest. Answers can come back in another
  // order than they were asked: one of an older round is never used.
  let round = 0;

  const send = () => {
    // A list about other text than the editor holds now waits for the next
    // round: its positions could point past the end.
    const doc = view.state.doc;
    const diagnostics = [
      ...(othersDoc === doc ? others : []),
      ...(oursDoc === doc ? ours : []),
    ];
    sending = true;
    try {
      view.dispatch(codemirror.setDiagnostics(view.state, diagnostics));
    } finally {
      sending = false;
    }
  };

  const lint = async () => {
    timer = undefined;
    const mine = round;
    if (!view.dom?.isConnected) {
      return;
    }

    // The switch can have flipped: the buttons follow it.
    keepButtons(editor);

    const hass = getHass();
    const yaml = editor.mode === "yaml";
    let next: Diagnostic[] = [];
    let doc = view.state.doc;
    let notLoaded = false;
    if (
      partOn("template_checks") &&
      hass &&
      (yaml || editor.mode === "jinja2")
    ) {
      const localize = await loadStrings(hass);
      doc = view.state.doc;
      const text = doc.toString();
      // The switch can flip while the strings load, and while Home
      // Assistant answers.
      if (partOn("template_checks")) {
        const findings = await askChecks(
          hass,
          text,
          yaml,
          checkContext(editor),
        );
        notLoaded = findings === NOT_LOADED;
        next = hintDiagnostics(text, hass, yaml, localize);
        if (findings !== NOT_LOADED) {
          next.push(...checkDiagnostics(findings, text, localize));
        }
      }
      // Typed on, or switched, while Home Assistant answered: the next
      // round has it.
      if (
        mine !== round ||
        !partOn("template_checks") ||
        view.state.doc !== doc
      ) {
        return;
      }
    }

    // The hints go out now, the checks once Spook is back. A change of the
    // text clears this timer, and starts counting again.
    if (notLoaded && reloadTries < RELOAD_TRIES) {
      reloadTries++;
      timer = setTimeout(run, RELOAD_WAIT_IN_MS);
    }

    if (!next.length && !ours.length) {
      return;
    }
    ours = next;
    oursDoc = doc;
    send();
  };

  const run = () => {
    lint().catch(() => {
      // The strings did not load: nothing to say then.
    });
  };

  const schedule = () => {
    clearTimeout(timer);
    round++;
    reloadTries = 0;
    timer = setTimeout(run, LINT_DELAY_IN_MS);
  };

  const listener = EditorView.updateListener.of((update: any) => {
    // The count of the Problems button follows the diagnostics: anybody's
    // new list, or a change of the text that took one along. Not from
    // inside the update: the toolbar is a property of the editor.
    if (
      update.docChanged ||
      update.transactions.some((transaction: any) =>
        transaction.effects.some((effect: any) =>
          effect.is(setDiagnosticsType),
        ),
      )
    ) {
      queueMicrotask(() => keepButtons(editor));
    }

    if (update.docChanged) {
      // Both lists are copies, so they move with the text like the ones
      // CodeMirror holds. Only a list of the text before this change: Home
      // Assistant sets its YAML error from inside the update of the change,
      // so this listener can hear that one first, already about the new
      // text.
      if (othersDoc === update.startState.doc) {
        others = mapDiagnostics(others, update.changes);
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
          others = effect.value.filter(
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

  view.dispatch({ effects: StateEffect.appendConfig.of(listener) });
  problemCounters.set(
    view,
    () => heldDiagnostics(view.state, lintField).length,
  );
  switchListeners.add(new WeakRef(schedule));
  schedule();
}

/**
 * The state field of `@codemirror/lint` that holds the diagnostics, which
 * Home Assistant does not export. `setDiagnostics` on a state without lint
 * adds the lint extension, and its first part is that field.
 */
function findLintField(codemirror: any, view: any, StateEffect: any): any {
  try {
    const blank = view.state.constructor.create();
    return codemirror
      .setDiagnostics(blank, [])
      .effects?.find((effect: any) => effect.is(StateEffect.appendConfig))
      ?.value?.[0];
  } catch {
    return undefined;
  }
}

/**
 * The diagnostics a state holds, everybody's: what `forEachDiagnostic` of
 * `@codemirror/lint` reads, which Home Assistant does not export. Anything
 * not as expected, and there are none.
 */
function heldDiagnostics(state: any, lintField: any): Diagnostic[] {
  try {
    const held = lintField && state.field(lintField, false)?.diagnostics;
    if (typeof held?.between !== "function") {
      return [];
    }

    // One diagnostic can be cut in several pieces, where others overlap it.
    const found = new Map<Diagnostic, { from: number; to: number }>();
    held.between(
      0,
      state.doc.length,
      (from: number, to: number, decoration: any) => {
        for (const diagnostic of decoration.spec?.diagnostics ?? []) {
          const seen = found.get(diagnostic);
          found.set(diagnostic, {
            from: Math.min(from, seen?.from ?? from),
            to: Math.max(to, seen?.to ?? to),
          });
        }
      },
    );

    const diagnostics = [...found].map(([diagnostic, range]) => ({
      ...diagnostic,
      ...range,
    }));
    return isDiagnosticList(diagnostics) ? diagnostics : [];
  } catch {
    return [];
  }
}

/** Spook's diagnostics for the text of an editor. */
export function hintDiagnostics(
  text: string,
  hass: HomeAssistant,
  yaml: boolean,
  localize: LocalizeFunc,
): Diagnostic[] {
  return findStatesHints(text, knownDomains(hass), yaml).map(
    ({ from, to, entityId, replacement }) => ({
      from,
      to,
      severity: "info",
      source: SOURCE,
      message: localize(stringKey("states_hint.message"), {
        replacement,
        entity_id: entityId,
      }),
      actions: [
        {
          name: localize(stringKey("states_hint.replace")),
          apply: (view, actionFrom, actionTo) =>
            view.dispatch({
              changes: { from: actionFrom, to: actionTo, insert: replacement },
            }),
        },
      ],
    }),
  );
}

/**
 * What Spook's template repairs would say about the text, as diagnostics.
 * One that comes with a certain replacement gets a button that puts it in:
 * see `quick-fixes.ts`.
 */
export function checkDiagnostics(
  findings: Parameters<typeof checkMessages>[0],
  text: string,
  localize: LocalizeFunc,
): Diagnostic[] {
  return checkMessages(findings, text.length, localize, stringKey).map(
    (finding) => {
      const { from, to, severity, message } = finding;
      const diagnostic: Diagnostic = {
        from,
        to,
        severity,
        message,
        source: SOURCE,
      };

      const fix = quickFix(finding, text);
      if (fix) {
        diagnostic.actions = [replaceAction(fix, from, localize)];
      }
      return diagnostic;
    },
  );
}

/**
 * The button that puts a replacement in, as one change: one undo takes it
 * back. The diagnostic moves with the text while it is shown, and the
 * button is handed where it starts now: the wrong text sits as far into
 * it as it did.
 */
function replaceAction(
  fix: QuickFix,
  diagnosticFrom: number,
  localize: LocalizeFunc,
): NonNullable<Diagnostic["actions"]>[number] {
  const offset = fix.from - diagnosticFrom;

  return {
    name: localize(stringKey("quick_fix.replace"), { value: fix.replacement }),
    apply: (view, actionFrom) => {
      const from = actionFrom + offset;
      const to = from + fix.written.length;

      // Typed over or around since, like its quotes taken away: what is
      // there now is not Spook's to replace.
      if (!fitsAt(view.state.doc.toString(), { ...fix, from, to })) {
        return;
      }
      // Its own undo step: a change without a user event joins the typing
      // just before it in CodeMirror's history, and a completion's does not.
      view.dispatch({
        changes: { from, to, insert: fix.replacement },
        userEvent: "input.complete",
      });
    },
  };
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
