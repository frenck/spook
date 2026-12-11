import { describe, expect, it, vi } from "vitest";
import {
  findDecorationKit,
  inlay,
  installDecorationLayer,
} from "../src/code-editor/decorations";

/* eslint-disable @typescript-eslint/no-explicit-any -- a fake of Home
   Assistant's CodeMirror, as loose as the real one is to Spook. */

/*
 * Home Assistant's CodeMirror, as far as `decorations.ts` reaches into it:
 * the classes the way CodeMirror lays them out (a decoration is a subclass
 * of `Decoration`, a widget one of `WidgetType`), and `setDiagnostics`,
 * which draws a diagnostic without length as a widget in a state field.
 */
const fakeCodeMirror = ({
  drawsWidget = true,
  activeLine = true,
}: { drawsWidget?: boolean; activeLine?: boolean } = {}) => {
  class RangeValue {
    range(from: number, to = from) {
      return { from, to, value: this };
    }
  }

  class RangeSet {
    constructor(public ranges: any[]) {}
    static empty = new RangeSet([]);
    static of(ranges: any[], sort = false) {
      return new RangeSet(
        sort ? [...ranges].sort((a, b) => a.from - b.from) : ranges,
      );
    }
    iter() {
      return { value: this.ranges[0]?.value ?? null };
    }
    map(changes: { shift: number }) {
      return new RangeSet(
        this.ranges.map((range) => ({
          ...range,
          from: range.from + changes.shift,
          to: range.to + changes.shift,
        })),
      );
    }
  }

  class Decoration extends RangeValue {
    constructor(public spec: any) {
      super();
    }
    static none = RangeSet.empty;
    static line = (spec: any) => new Decoration(spec);
    static mark = (spec: any) => new Decoration(spec);
    static widget = (spec: any) => new PointDecoration(spec);
    static set = (ranges: any[], sort = false) => RangeSet.of(ranges, sort);
  }
  class PointDecoration extends Decoration {}

  class WidgetType {
    eq() {
      return false;
    }
    compare(other: any) {
      return this === other;
    }
    ignoreEvent() {
      return true;
    }
  }
  class DiagnosticWidget extends WidgetType {}

  class StateEffectType {
    constructor(public spec?: any) {}
    of(value: unknown) {
      return new StateEffect(this, value);
    }
  }
  class StateEffect {
    constructor(
      public type: unknown,
      public value: any,
    ) {}
    is(type: unknown) {
      return this.type === type;
    }
    static define = (spec?: any) => new StateEffectType(spec);
    static appendConfig = new StateEffectType();
  }

  class StateField {
    constructor(public spec: any) {}
    static define = (spec: any) => new StateField(spec);
  }

  class ViewPlugin {
    static define() {}
    static fromClass() {}
  }
  const activeLinePlugin = new ViewPlugin();

  const lintField = new StateField({});

  class EditorState {
    constructor(public lint?: RangeSet) {}
    static create = () => new EditorState();
    update(spec: any) {
      const diagnostics = spec.effects[0].value;
      const drawn = diagnostics.map((diagnostic: any) =>
        drawsWidget
          ? Decoration.widget({ widget: new DiagnosticWidget() }).range(
              diagnostic.from,
            )
          : Decoration.mark({}).range(diagnostic.from, diagnostic.to),
      );
      return { state: new EditorState(RangeSet.of(drawn)) };
    }
    field(field: unknown) {
      return field === lintField ? { diagnostics: this.lint } : undefined;
    }
  }

  const dispatched: any[] = [];
  class EditorView {
    state = new EditorState();
    static scrollIntoView = () => new StateEffect(undefined, undefined);
    static decorations = { from: (field: unknown) => ({ provides: field }) };
    static theme = (spec: unknown) => ({ theme: spec });
    static updateListener = { of: (listener: unknown) => ({ listener }) };
    dispatch(spec: any) {
      dispatched.push(spec);
    }
  }

  const codemirror: Record<string, any> = {
    setDiagnostics: (_state: unknown, diagnostics: unknown[]) => ({
      effects: [
        new StateEffect("setDiagnostics", diagnostics),
        StateEffect.appendConfig.of([lintField]),
      ],
    }),
  };
  if (activeLine) {
    codemirror.highlightActiveLine = () => activeLinePlugin;
  }

  return {
    view: new EditorView(),
    codemirror,
    dispatched,
    classes: {
      Decoration,
      WidgetType,
      StateField,
      StateEffect,
      EditorView,
      ViewPlugin,
    },
  };
};

describe("findDecorationKit", () => {
  it("finds the public classes, not the subclasses CodeMirror draws with", () => {
    const { view, codemirror, classes } = fakeCodeMirror();
    expect(findDecorationKit(view, codemirror)).toEqual(classes);
  });

  it("finds the same kit again for every editor of that CodeMirror", () => {
    const { view, codemirror } = fakeCodeMirror();
    const setDiagnostics = vi.spyOn(codemirror, "setDiagnostics");

    const first = findDecorationKit(view, codemirror);
    expect(findDecorationKit(view, codemirror)).toBe(first);
    expect(setDiagnostics).toHaveBeenCalledTimes(1);
  });

  it("does without `ViewPlugin` when the editor hands none over", () => {
    const { view, codemirror, classes } = fakeCodeMirror({
      activeLine: false,
    });
    expect(findDecorationKit(view, codemirror)).toEqual({
      ...classes,
      ViewPlugin: undefined,
    });
  });

  it("finds nothing without `setDiagnostics`", () => {
    const { view, codemirror } = fakeCodeMirror();
    delete codemirror.setDiagnostics;
    expect(findDecorationKit(view, codemirror)).toBeUndefined();
  });

  it("finds nothing when lint draws no widget", () => {
    const { view, codemirror } = fakeCodeMirror({ drawsWidget: false });
    expect(findDecorationKit(view, codemirror)).toBeUndefined();
  });

  it("finds nothing, and throws nothing, when `setDiagnostics` throws", () => {
    const { view, codemirror } = fakeCodeMirror();
    codemirror.setDiagnostics = () => {
      throw new Error("not what Spook expects");
    };
    expect(findDecorationKit(view, codemirror)).toBeUndefined();
  });

  it("finds nothing on something that is no view", () => {
    expect(findDecorationKit(undefined, undefined)).toBeUndefined();
    expect(findDecorationKit({ state: {} }, {})).toBeUndefined();
  });
});

describe("installDecorationLayer", () => {
  it("draws nothing, and dispatches nothing, without a kit", () => {
    const { view, codemirror, dispatched } = fakeCodeMirror();
    delete codemirror.setDiagnostics;

    expect(installDecorationLayer(view, codemirror)).toBeUndefined();
    expect(dispatched).toEqual([]);
  });

  it("appends its field and its theme to the editor", () => {
    const { view, codemirror, dispatched, classes } = fakeCodeMirror();
    const theme = { ".spook-x": { color: "red" } };

    installDecorationLayer(view, codemirror, theme);

    const [appended] = dispatched;
    const effect = appended.effects;
    expect(effect.is(classes.StateEffect.appendConfig)).toBe(true);
    const [field, themed] = effect.value;
    expect(field).toBeInstanceOf(classes.StateField);
    expect(field.spec.provide(field)).toEqual({ provides: field });
    expect(themed).toEqual({ theme });
  });

  it("replaces what it drew, sorted, and moves it along with edits", () => {
    const { view, codemirror, dispatched, classes } = fakeCodeMirror();
    const layer = installDecorationLayer(view, codemirror)!;
    const field = dispatched[0].effects.value;
    const { update, create } = field.spec;

    const mark = classes.Decoration.mark({ class: "x" });
    layer.set([mark.range(8, 9), mark.range(2, 4)]);
    const replace = dispatched[1].effects;
    expect(replace.value.ranges.map((range: any) => range.from)).toEqual([
      2, 8,
    ]);

    // An edit alone moves what is there.
    const drawn = update(create(), {
      changes: { shift: 0 },
      effects: [replace],
    });
    const moved = update(drawn, { changes: { shift: 3 }, effects: [] });
    expect(moved.ranges.map((range: any) => range.from)).toEqual([5, 11]);

    // Clearing draws nothing again.
    layer.clear();
    const cleared = update(moved, {
      changes: { shift: 0 },
      effects: [dispatched[2].effects],
    });
    expect(cleared).toBe(classes.Decoration.none);
  });
});

describe("inlay", () => {
  it("is a widget of the editor's own `WidgetType`, drawn as its text", () => {
    const { view, codemirror, classes } = fakeCodeMirror();
    const kit = findDecorationKit(view, codemirror)!;

    const widget: any = inlay(kit, "Kitchen light", "spook-inlay");
    expect(widget).toBeInstanceOf(classes.WidgetType);

    const element = widget.toDOM();
    expect(element.className).toBe("spook-inlay");
    expect(element.textContent).toBe("Kitchen light");
  });

  it("equals another of the same text, so CodeMirror keeps it drawn", () => {
    const { view, codemirror } = fakeCodeMirror();
    const kit = findDecorationKit(view, codemirror)!;

    const widget: any = inlay(kit, "Kitchen light", "spook-inlay");
    expect(widget.eq(inlay(kit, "Kitchen light", "spook-inlay"))).toBe(true);
    expect(widget.eq(inlay(kit, "Hallway", "spook-inlay"))).toBe(false);
    expect(inlay(kit, "a", "b").constructor).toBe(widget.constructor);
  });
});
