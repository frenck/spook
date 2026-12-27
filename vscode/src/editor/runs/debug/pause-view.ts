import { t } from "../../../i18n.ts";
import type { Inspection } from "./inspect-pause.ts";
import type { Variable } from "./scope.ts";

type DisplayVariable = {
  name: string;
  value: string;
  variablesReference: number;
};
type SourceFile = { path: string; name?: string };
type Frame = {
  id: number;
  name: string;
  line: number;
  column: number;
  source: SourceFile;
};
type Scope = { name: string; variablesReference: number; expensive: boolean };

// The call stack of one pause, with the variables by the handle that VS Code
// asks for them with.
export type PauseView = {
  frames: Frame[];
  scopes: Map<number, Scope[]>;
  values: Map<number, DisplayVariable[]>;
};

export function pauseView(
  pause: { path: string; scope?: Variable[]; inspection: Inspection },
  source: { file: SourceFile; paths: ReadonlyMap<string, number> },
  nextHandle: () => number,
): PauseView {
  const { path, scope, inspection } = pause;
  const frames: Frame[] = [];
  const scopes = new Map<number, Scope[]>();
  const values = new Map<number, DisplayVariable[]>();

  function register(reference: number, entries: Variable[]) {
    values.set(
      reference,
      entries.map(({ name, value, children }) => {
        if (!children?.length) return { name, value, variablesReference: 0 };
        const variablesReference = nextHandle();
        register(variablesReference, children);
        return { name, value, variablesReference };
      }),
    );
  }

  const earlier = inspection.earlier.map((visit, index) => {
    const variablesReference = nextHandle();
    register(variablesReference, visit.variables);
    return {
      path: visit.path,
      scope: {
        name: t(
          "Earlier change {0} · Line {1} · {2}",
          index + 1,
          visit.line,
          visit.path,
        ),
        variablesReference,
        expensive: true,
      },
    };
  });

  // Serial child actions write through to the run. Only the innermost
  // repeat binding is visible in Core's snapshot. Never infer a shadowed
  // outer binding from trace history, or show an inner one above its loop.
  let snapshot: number | undefined;
  let shared: number | undefined;
  function snapshotOf(entries: Variable[], outsideLoop: boolean) {
    if (snapshot === undefined) {
      snapshot = nextHandle();
      register(snapshot, entries);
    }
    if (!outsideLoop) return snapshot;
    if (shared === undefined) {
      shared = nextHandle();
      const rows = values.get(snapshot) ?? [];
      values.set(
        shared,
        rows.filter((row) => row.name !== "repeat"),
      );
    }
    return shared;
  }

  // Only mapped ancestors in the attached YAML belong on the stack.
  // Earlier siblings and repeat iterations belong in history instead.
  const branchOwner = path.lastIndexOf("/parallel/");
  const repeatOwner = path.lastIndexOf("/repeat/sequence/");
  for (
    let action = path;
    action;
    action = action.slice(0, Math.max(0, action.lastIndexOf("/")))
  ) {
    const line = source.paths.get(action);
    if (!line) continue;
    const id = nextHandle();
    const currentAction = action === path;
    frames.push({
      id,
      name: currentAction ? path : t("Enclosing action · {0}", action),
      source: source.file,
      line,
      column: 1,
    });

    const rows = earlier
      .filter((visit) => currentAction || visit.path === action)
      .map((visit) => visit.scope);
    if (currentAction) {
      register(id, inspection.current);
      rows.unshift({
        name: t("Recorded variable changes"),
        variablesReference: id,
        expensive: !!scope,
      });
    }
    // Protected branch variables are not visible above the fork.
    if (scope && action.length > branchOwner)
      rows.unshift({
        name: currentAction
          ? t("Current variables")
          : t("Shared variables at pause"),
        variablesReference: snapshotOf(
          scope,
          repeatOwner >= 0 && action.length < repeatOwner,
        ),
        expensive: false,
      });
    scopes.set(id, rows);
  }
  return { frames, scopes, values };
}
