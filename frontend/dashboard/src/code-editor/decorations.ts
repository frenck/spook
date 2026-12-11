/**
 * Spook's own marks on the lines of Home Assistant's code editor: a class
 * on a line, a class on a piece of text, and a bit of text of Spook's own
 * after it, like the name of an entity after its ID.
 *
 * CodeMirror draws those as decorations, and Home Assistant exports none of
 * what makes one: no `Decoration`, no `WidgetType`, no `StateField`. A
 * second copy from Spook's bundle is no way out: the editor's
 * `@codemirror/state` refuses it. So Spook finds the editor's own, through
 * `setDiagnostics`, which Home Assistant does export. Sent to a blank state
 * of the editor's own `EditorState`, a diagnostic without length comes out
 * as CodeMirror draws it: a `Decoration.widget` around a `DiagnosticWidget`,
 * held in the lint extension's `StateField`. The classes those are made of
 * are the ones Spook needs. The editor itself is not touched for it.
 *
 * No imports, on purpose: the canary (`scripts/check-code-editor.ts`) runs
 * this file against the CodeMirror Home Assistant pins.
 */

/* eslint-disable @typescript-eslint/no-explicit-any -- CodeMirror is Home
   Assistant's copy, and its types are not ours to import. */

/** The classes of the editor's own CodeMirror that decorations take. */
export interface DecorationKit {
  /** `@codemirror/view`: `Decoration.line`, `.mark`, `.widget`, `.set`. */
  Decoration: any;
  /** `@codemirror/view`: the base class of a widget. */
  WidgetType: any;
  /** `@codemirror/state`: a value kept in the state, moved along by edits. */
  StateField: any;
  /** `@codemirror/state`: `StateEffect.define`, `.appendConfig`. */
  StateEffect: any;
  /** `@codemirror/view`: `EditorView.decorations`, `.theme`. */
  EditorView: any;
  /**
   * `@codemirror/view`, for decorations of only the lines on screen.
   * Undefined when the editor does not hand it over.
   */
  ViewPlugin: any;
}

/**
 * A theme for the editor: selectors to their styles, like `EditorView.theme`
 * takes. An at-rule, like `@keyframes`, holds styles by selector itself.
 */
export type DecorationTheme = Record<
  string,
  Record<string, string | Record<string, string>>
>;

/** What Spook draws on one editor. */
export interface DecorationLayer {
  readonly kit: DecorationKit;
  /**
   * Draws these, in place of what the layer drew before. Ranges of the
   * kit's `Decoration`, in any order. From then on they move along with
   * every edit, until the next `set`. Never from inside an update of the
   * editor: CodeMirror refuses a dispatch there.
   */
  set(decorations: readonly any[]): void;
  /** Takes everything this layer drew off the editor. */
  clear(): void;
}

// The kit is the same for every editor on the page: one per copy of
// CodeMirror, found once.
const kits = new WeakMap<object, DecorationKit | null>();

/**
 * The classes decorations are made of, from the editor's own CodeMirror.
 * Undefined when any one is not where Spook expects it: then Spook draws
 * nothing, and the editor stays Home Assistant's own.
 */
export function findDecorationKit(
  view: any,
  codemirror: any,
): DecorationKit | undefined {
  const EditorState = view?.state?.constructor;
  if (typeof EditorState?.create !== "function") {
    return undefined;
  }

  if (!kits.has(EditorState)) {
    let kit: DecorationKit | undefined;
    try {
      kit = probeKit(view, codemirror, EditorState);
    } catch {
      kit = undefined;
    }
    kits.set(EditorState, kit ?? null);
  }
  return kits.get(EditorState) ?? undefined;
}

function probeKit(
  view: any,
  codemirror: any,
  EditorState: any,
): DecorationKit | undefined {
  // Neither is exported by Home Assistant, both are public CodeMirror: the
  // view's class, and the class of the effect `scrollIntoView` makes.
  const EditorView = view.constructor;
  const StateEffect = EditorView?.scrollIntoView?.(0)?.constructor;
  if (
    typeof EditorView?.decorations?.from !== "function" ||
    typeof EditorView?.theme !== "function" ||
    typeof StateEffect?.define !== "function" ||
    typeof StateEffect?.appendConfig?.of !== "function" ||
    typeof codemirror?.setDiagnostics !== "function"
  ) {
    return undefined;
  }

  // A diagnostic of no length, on a blank state: the lint extension comes
  // along with it, and draws it as a widget. Its field is the first part of
  // that extension, the way `enrich.ts` finds it too.
  const blank = EditorState.create({ doc: "x" });
  const spec = codemirror.setDiagnostics(blank, [
    { from: 0, to: 0, severity: "info", message: "" },
  ]);
  const lintField = spec?.effects?.find((effect: any) =>
    effect.is(StateEffect.appendConfig),
  )?.value?.[0];
  if (!lintField) {
    return undefined;
  }

  const held = blank.update(spec).state.field(lintField, false)?.diagnostics;
  const drawn = held?.iter?.().value;

  const Decoration = rootClassWith(drawn?.constructor, (candidate) =>
    ["line", "mark", "widget", "set"].every((name) =>
      Object.prototype.hasOwnProperty.call(candidate, name),
    ),
  );
  const WidgetType = rootClassWith(
    drawn?.spec?.widget?.constructor,
    (candidate) =>
      Object.getPrototypeOf(candidate) === Function.prototype &&
      ["eq", "compare", "ignoreEvent"].every((name) =>
        Object.prototype.hasOwnProperty.call(candidate.prototype, name),
      ),
  );
  const StateField = lintField.constructor;
  if (!Decoration || !WidgetType || typeof StateField?.define !== "function") {
    return undefined;
  }

  // Exported by Home Assistant, as a function that hands out its plugin.
  const ViewPlugin = codemirror.highlightActiveLine?.()?.constructor;

  return {
    Decoration,
    WidgetType,
    StateField,
    StateEffect,
    EditorView,
    ViewPlugin:
      typeof ViewPlugin?.define === "function" &&
      typeof ViewPlugin?.fromClass === "function"
        ? ViewPlugin
        : undefined,
  };
}

/**
 * The class up the chain of `start`, itself included, that `fits`. A
 * decoration is a `PointDecoration`, a subclass of `Decoration` that
 * CodeMirror keeps to itself, and a widget a subclass of `WidgetType`: the
 * public class is somewhere above, found by what it has.
 */
function rootClassWith(
  start: any,
  fits: (candidate: any) => boolean,
): any | undefined {
  for (
    let candidate = start;
    typeof candidate === "function" && candidate !== Function.prototype;
    candidate = Object.getPrototypeOf(candidate)
  ) {
    if (fits(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * A layer of decorations of Spook's on an editor, with the styles they
 * need. Undefined when the editor's CodeMirror is not what Spook expects.
 *
 * What it draws lives in a state field: CodeMirror moves it along with
 * every edit itself, and Home Assistant's reconfigures of the editor leave
 * an appended field alone.
 */
export function installDecorationLayer(
  view: any,
  codemirror: any,
  theme?: DecorationTheme,
): DecorationLayer | undefined {
  const kit = findDecorationKit(view, codemirror);
  if (!kit) {
    return undefined;
  }

  const { Decoration, EditorView, StateEffect, StateField } = kit;

  // Sent along with changes, the new set moves with them too.
  const replace = StateEffect.define({
    map: (decorations: any, changes: any) => decorations.map(changes),
  });
  const field = StateField.define({
    create: () => Decoration.none,
    update(decorations: any, transaction: any) {
      let next = decorations.map(transaction.changes);
      for (const effect of transaction.effects) {
        if (effect.is(replace)) {
          next = effect.value;
        }
      }
      return next;
    },
    provide: (self: any) => EditorView.decorations.from(self),
  });

  view.dispatch({
    effects: StateEffect.appendConfig.of(
      theme ? [field, EditorView.theme(theme)] : field,
    ),
  });

  const send = (decorations: any) =>
    view.dispatch({ effects: replace.of(decorations) });

  return {
    kit,
    set: (decorations) => send(Decoration.set(decorations, true)),
    clear: () => send(Decoration.none),
  };
}

// One class of inlay per copy of CodeMirror, so CodeMirror can tell two of
// them apart from other widgets, and redraws only what changed.
const inlayClasses = new WeakMap<
  object,
  new (text: string, className: string) => object
>();

/**
 * A widget that shows a bit of text in the line, like an inlay hint: the
 * name of an entity after its ID. Place it with `Decoration.widget`.
 */
export function inlay(
  kit: DecorationKit,
  text: string,
  className: string,
): object {
  let Inlay = inlayClasses.get(kit.WidgetType);
  if (!Inlay) {
    Inlay = class extends (kit.WidgetType as new () => object) {
      text: string;
      className: string;

      constructor(text: string, className: string) {
        super();
        this.text = text;
        this.className = className;
      }

      eq(other: { text: string; className: string }): boolean {
        return other.text === this.text && other.className === this.className;
      }

      toDOM(): HTMLElement {
        const element = document.createElement("span");
        element.className = this.className;
        element.textContent = this.text;
        return element;
      }
    };
    inlayClasses.set(kit.WidgetType, Inlay);
  }
  return new Inlay(text, className);
}

/** The classes and the facet a column of Spook's in the gutter takes. */
export interface GutterKit {
  /** `@codemirror/view`: the base class of what a gutter shows on a line. */
  GutterMarker: any;
  /** `@codemirror/state`: the set markers are held in, `RangeSet.of`. */
  RangeSet: any;
  /** `@codemirror/view`: the facet every column of the gutter is a value of. */
  activeGutters: any;
  /** What `gutter()` fills a column with, besides what Spook sets. */
  defaults: Record<string, unknown>;
  /** The extensions that come with a column, like the plugin drawing them. */
  extensions: any[];
  /**
   * The markers of the lint column of a view, Home Assistant's. Undefined
   * when the view has no lint column.
   */
  lintMarkers(view: any): any;
}

const gutterKits = new WeakMap<object, GutterKit | null>();

/**
 * What a column of Spook's own in the gutter is made of, from the editor's
 * own CodeMirror. Home Assistant exports no `gutter()` and no
 * `GutterMarker`, but it does export `lintGutter()`: the column of the
 * lint, made by `gutter()`, so a value of the facet every column is, with
 * every default `gutter()` fills in. On a blank state with a diagnostic,
 * that column holds a marker, a `GutterMarker` of its own. Undefined when
 * any of it is not where Spook expects it.
 */
export function findGutterKit(
  view: any,
  codemirror: any,
): GutterKit | undefined {
  const EditorState = view?.state?.constructor;
  if (typeof EditorState?.create !== "function") {
    return undefined;
  }

  if (!gutterKits.has(EditorState)) {
    let kit: GutterKit | undefined;
    try {
      kit = probeGutterKit(view, codemirror, EditorState);
    } catch {
      kit = undefined;
    }
    gutterKits.set(EditorState, kit ?? null);
  }
  return gutterKits.get(EditorState) ?? undefined;
}

const LINT_GUTTER_CLASS = "cm-gutter-lint";

function probeGutterKit(
  view: any,
  codemirror: any,
  EditorState: any,
): GutterKit | undefined {
  const decorations = findDecorationKit(view, codemirror);
  if (!decorations || typeof codemirror?.lintGutter !== "function") {
    return undefined;
  }

  // The column of the lint: `gutter()` is a list of the plugin that draws
  // the gutters and a value of `activeGutters`, the config of the column.
  let column: { list: any[]; provider: any } | undefined;
  const walk = (extension: any, depth: number) => {
    if (column || depth > 8 || !Array.isArray(extension)) {
      return;
    }
    const provider = extension.find(
      (item: any) =>
        item?.value?.class === LINT_GUTTER_CLASS &&
        typeof item?.facet?.of === "function",
    );
    if (provider) {
      column = { list: extension, provider };
      return;
    }
    for (const item of extension) {
      walk(item, depth + 1);
    }
  };
  const lintGutter = codemirror.lintGutter();
  walk(lintGutter, 0);
  const config = column?.provider.value;
  if (!column || typeof config?.markers !== "function") {
    return undefined;
  }

  // A diagnostic on a blank state with the lint column: its marker.
  let state = EditorState.create({ doc: "x", extensions: [lintGutter] });
  state = state.update(
    codemirror.setDiagnostics(state, [
      { from: 0, to: 0, severity: "info", message: "" },
    ]),
  ).state;
  const marker = config.markers({ state })?.iter?.().value;
  const GutterMarker = rootClassWith(
    marker?.constructor,
    (candidate) =>
      ["compare", "eq", "destroy"].every((name) =>
        Object.prototype.hasOwnProperty.call(candidate.prototype, name),
      ) && "elementClass" in candidate.prototype,
  );
  const RangeSet = decorations.Decoration.none?.constructor;
  if (!GutterMarker || typeof RangeSet?.of !== "function") {
    return undefined;
  }

  return {
    GutterMarker,
    RangeSet,
    activeGutters: column.provider.facet,
    defaults: { ...config },
    extensions: column.list.filter((item) => item !== column!.provider),
    // The lint's markers live in a field of its own: a view without the
    // lint column does not have it, and reading it throws.
    lintMarkers: (editorView: any) => {
      try {
        return config.markers(editorView) ?? undefined;
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * Marks of Spook's in the space of the lint column, Home Assistant's: the
 * gutter gets no wider for them.
 */
export interface LintColumnMarks {
  readonly kit: GutterKit;
  /**
   * Whether the editor has the lint column, and so room for a mark. Home
   * Assistant drops it in an editor that is read-only.
   */
  hasRoom(): boolean;
  /**
   * Shows these markers, ranges of the kit's `GutterMarker` at the start
   * of a line, in place of the ones before. On a line where the lint has a
   * marker of its own, the lint wins: Spook's does not show. Never from
   * inside an update of the editor.
   */
  set(markers: readonly any[]): void;
}

/**
 * A column of Spook's own in the gutter, after Home Assistant's (the line
 * numbers, the folds and the lint), of no width at all. What it shows,
 * `theme` places over the lint column next to it: the gutter keeps the
 * width Home Assistant gives it. Undefined when the editor's CodeMirror is
 * not what Spook expects.
 */
export function installLintColumnMarks(
  view: any,
  codemirror: any,
  className: string,
  theme?: DecorationTheme,
): LintColumnMarks | undefined {
  const decorations = findDecorationKit(view, codemirror);
  const kit = findGutterKit(view, codemirror);
  if (!decorations || !kit) {
    return undefined;
  }

  const { EditorView, StateEffect, StateField } = decorations;
  const { RangeSet } = kit;

  const replace = StateEffect.define({
    map: (markers: any, changes: any) => markers.map(changes),
  });
  const field = StateField.define({
    create: () => RangeSet.empty,
    update(markers: any, transaction: any) {
      let next = markers.map(transaction.changes);
      for (const effect of transaction.effects) {
        if (effect.is(replace)) {
          next = effect.value;
        }
      }
      return next;
    },
  });

  // Asked on every update of the editor, so a lint marker that comes or
  // goes hides or shows Spook's on its line right away.
  const shown = (editorView: any) => {
    const markers = editorView.state.field(field, false);
    const lint = kit.lintMarkers(editorView);
    if (!markers?.size || !lint) {
      return RangeSet.empty;
    }

    const linted = new Set<number>();
    for (const cursor = lint.iter(); cursor.value; cursor.next()) {
      linted.add(cursor.from);
    }
    const kept: any[] = [];
    for (const cursor = markers.iter(); cursor.value; cursor.next()) {
      if (!linted.has(cursor.from)) {
        kept.push(cursor.value.range(cursor.from));
      }
    }
    return RangeSet.of(kept, true);
  };

  const column = kit.activeGutters.of({
    ...kit.defaults,
    class: className,
    renderEmptyElements: false,
    markers: shown,
    lineMarker: () => null,
    widgetMarker: () => null,
    lineMarkerChange: null,
    initialSpacer: null,
    updateSpacer: null,
    domEventHandlers: {},
    side: "before",
  });

  view.dispatch({
    effects: StateEffect.appendConfig.of([
      field,
      ...kit.extensions,
      column,
      EditorView.theme({
        // No width, and what is in it shows past its edge: over the lint
        // column, to the left of it.
        [`.${className}`]: { width: "0", minWidth: "0", overflow: "visible" },
        [`.${className} .cm-gutterElement`]: {
          position: "relative",
          width: "0",
          padding: "0",
          overflow: "visible",
        },
      }),
      ...(theme ? [EditorView.theme(theme)] : []),
    ]),
  });

  return {
    kit,
    hasRoom: () => kit.lintMarkers(view) !== undefined,
    set: (markers) =>
      view.dispatch({ effects: replace.of(RangeSet.of(markers, true)) }),
  };
}
