import {
  type DebugAdapter,
  type DebugProtocolMessage,
  EventEmitter,
  Uri,
  window,
} from "vscode";

import { t } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import { parallelSibling } from "./parallel.ts";
import type { attach, Hit } from "./session.ts";
import type { debugSource } from "./source.ts";

type Source = NonNullable<Awaited<ReturnType<typeof debugSource>>>;
type Link = Awaited<ReturnType<typeof attach>>;
type Inspection = NonNullable<Awaited<ReturnType<Source["inspect"]>>>;
type DisplayVariable = {
  name: string;
  value: string;
  variablesReference: number;
};
type Frame = {
  id: number;
  name: string;
  line: number;
  column: number;
  source: { path: string; name?: string };
};
type Scope = { name: string; variablesReference: number; expensive: boolean };
type Pause = Hit & {
  id: number;
  label: string;
  line: number;
  frames: Frame[];
  scopes: Map<number, Scope[]>;
  values: Map<number, DisplayVariable[]>;
};

// VS Code may encode the port in the virtual path and normalize the
// authority. A matching filename or a filesystem path is never enough.
function sameSource(uri: Uri, path: unknown) {
  if (typeof path !== "string" || /%2f/i.test(path)) return false;
  if (path === uri.toString()) return true;
  try {
    const other = Uri.parse(path, true);
    return (
      other.scheme.toLowerCase() === uri.scheme.toLowerCase() &&
      other.authority.toLowerCase() === uri.authority.toLowerCase() &&
      other.path === uri.path &&
      other.query === uri.query &&
      other.fragment === uri.fragment
    );
  } catch {
    return false;
  }
}

export function debugAdapter(
  uri: Uri,
  source: Source,
  link: Link,
  current: () => boolean,
  end: () => void,
): DebugAdapter & {
  hit(event: Hit): Promise<void>;
  stop(): Promise<void>;
} {
  const output = new EventEmitter<DebugProtocolMessage>();
  const paused = new Map<number, Pause>();
  const inspections = new Map<string, symbol>();
  // Core doesn't report when a resumed run finishes. Keep only recent labels
  // between pauses, without retaining its variables or reusing its handles.
  const resumed = new Map<string, string>();
  let nextRun = 0;
  let handle = 0;
  const lines = new Map([...source.paths].map(([path, line]) => [line, path]));
  const file = { path: uri.toString(), name: uri.path.split("/").at(-1) };
  let seq = 0,
    next = 0;
  let attached = false,
    ended = false;
  const event = (event: string, body?: object) =>
    output.fire({ seq: ++seq, type: "event", event, body });

  function finish() {
    if (ended) return;
    ended = true;
    paused.clear();
    inspections.clear();
    resumed.clear();
    event("terminated");
    end();
  }

  function live() {
    if (!ended && current()) return true;
    finish();
    return false;
  }

  async function hit({ runId, path, scope }: Hit) {
    if (!live()) return;
    const stop = inspections.get(runId) ?? Symbol();
    inspections.set(runId, stop);
    const line = source.paths.get(path);
    const variables =
      line && (await source.inspect(runId, path).catch(() => undefined));
    if (!live() || inspections.get(runId) !== stop) return;
    const siblings = [...paused.values()].filter((p) => p.runId === runId);
    if (
      !line ||
      !variables ||
      siblings.some((p) => !parallelSibling(path, p.path))
    ) {
      finish();
      void window.showWarningMessage(
        t(
          "The paused action could not be verified against the saved item. Debugging ended. Check the run in Home Assistant.",
        ),
      );
      return;
    }
    // A repeat may revisit the same action. Fresh handles keep an old
    // Variables request or picker from operating on the next pause.
    const id = ++next;
    const label =
      siblings[0]?.label ?? resumed.get(runId) ?? t("Run {0}", ++nextRun);
    resumed.delete(runId);
    // Only mapped ancestors in the attached YAML belong on the stack.
    // Earlier siblings and repeat iterations belong in history instead.
    const frames: Frame[] = [];
    const scopes = new Map<number, Scope[]>();
    const values = new Map<number, DisplayVariable[]>();
    function register(reference: number, entries: Inspection["current"]) {
      values.set(
        reference,
        entries.map(({ name, value, children }) => {
          const variablesReference = children?.length ? ++handle : 0;
          if (children && variablesReference)
            register(variablesReference, children);
          return { name, value, variablesReference };
        }),
      );
    }
    const earlier = variables.earlier.map((visit, index) => {
      const variablesReference = ++handle;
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
    const branchOwner = path.lastIndexOf("/parallel/");
    const repeatOwner = path.lastIndexOf("/repeat/sequence/");
    let snapshot: number | undefined;
    let shared: number | undefined;
    for (
      let action = path;
      action;
      action = action.slice(0, Math.max(0, action.lastIndexOf("/")))
    ) {
      const location = source.paths.get(action);
      if (!location) continue;
      const frameId = ++handle;
      const currentAction = action === path;
      frames.push({
        id: frameId,
        name: currentAction ? path : t("Enclosing action · {0}", action),
        source: file,
        line: location,
        column: 1,
      });
      const rows = earlier
        .filter((visit) => currentAction || visit.path === action)
        .map((visit) => visit.scope);
      if (currentAction) {
        register(frameId, variables.current);
        rows.unshift({
          name: t("Recorded variable changes"),
          variablesReference: frameId,
          expensive: !!scope,
        });
      }
      // Protected branch variables are not visible above the fork.
      if (scope && action.length > branchOwner) {
        if (snapshot === undefined) {
          snapshot = ++handle;
          register(snapshot, scope);
        }
        const outsideLoop = repeatOwner >= 0 && action.length < repeatOwner;
        if (outsideLoop && shared === undefined) {
          shared = ++handle;
          values.set(
            shared,
            values.get(snapshot)!.filter((row) => row.name !== "repeat"),
          );
        }
        rows.unshift({
          name: currentAction
            ? t("Current variables")
            : t("Shared variables at pause"),
          variablesReference: outsideLoop ? shared! : snapshot,
          expensive: false,
        });
      }
      scopes.set(frameId, rows);
    }
    paused.set(id, { runId, path, id, label, line, frames, scopes, values });
    event("thread", { reason: "started", threadId: id });
    event("stopped", {
      reason: "breakpoint",
      threadId: id,
      allThreadsStopped: false,
    });
  }

  async function resume(pause: Pause, mode: "stop" | "continue" | "step") {
    // Core continues all paused branches of one run with a single request.
    // Invalidate pending trace reads before that request can cause a new hit.
    inspections.delete(pause.runId);
    const group = [...paused.values()].filter((p) => p.runId === pause.runId);
    for (const member of group) paused.delete(member.id);
    // A repeat may hit its next breakpoint before resume returns.
    if (mode !== "stop") {
      resumed.set(pause.runId, pause.label);
      if (resumed.size > 128) resumed.delete(resumed.keys().next().value!);
    }
    await link.resume(pause.runId, mode);
    if (!live()) return;
    for (const member of group) {
      event("continued", { threadId: member.id, allThreadsContinued: false });
      event("thread", { reason: "exited", threadId: member.id });
    }
  }

  async function stop() {
    if (!live()) return;
    const choices = [
      ...new Map([...paused.values()].map((p) => [p.runId, p])).values(),
    ].map((pause) => ({
      label: pause.label,
      description: t("Line {0}", pause.line),
      pause,
    }));
    if (!choices.length) {
      void window.showInformationMessage(
        t("There are no paused Home Assistant runs."),
      );
      return;
    }
    const selected =
      choices.length === 1
        ? choices[0]
        : await window.showQuickPick(choices, {
            title: t("Stop a Paused Home Assistant Run"),
          });
    if (
      !selected ||
      !live() ||
      paused.get(selected.pause.id) !== selected.pause
    )
      return;
    try {
      await resume(selected.pause, "stop");
    } catch {
      finish();
      void window.showWarningMessage(
        t("Could not confirm the stop. Check the run in Home Assistant."),
      );
    }
  }

  async function handleMessage(message: DebugProtocolMessage) {
    if (
      !mapping(message) ||
      message.type !== "request" ||
      typeof message.command !== "string" ||
      typeof message.seq !== "number"
    )
      return;
    const { command, seq: request_seq } = message;
    const args = mapping(message.arguments) ? message.arguments : {};
    function reply(body?: object, message?: string) {
      output.fire({
        seq: ++seq,
        type: "response",
        request_seq,
        command,
        success: !message,
        message,
        body,
      });
    }
    if (command === "disconnect") {
      reply();
      finish();
      return;
    }
    if (!live()) return;
    if (command === "initialize")
      return reply({
        supportsConfigurationDoneRequest: true,
        supportsSingleThreadExecutionRequests: true,
      });
    if (command === "attach" && !attached) {
      attached = true;
      event("initialized");
      return reply();
    }
    if (!attached)
      return reply(undefined, t("Attach to the saved item first."));
    try {
      switch (command) {
        case "configurationDone":
        case "setExceptionBreakpoints":
          return reply();
        case "setBreakpoints": {
          const same =
            mapping(args.source) &&
            sameSource(uri, args.source.path) &&
            !args.sourceModified &&
            !args.source.sourceReference;
          const requested: unknown[] = Array.isArray(args.breakpoints)
            ? args.breakpoints
            : Array.isArray(args.lines)
              ? args.lines.map((line) => ({ line }))
              : [];
          const paths = new Set<string>();
          const breakpoints = requested.map((entry) => {
            const path =
              same &&
              mapping(entry) &&
              typeof entry.line === "number" &&
              !entry.condition &&
              !entry.hitCondition &&
              !entry.logMessage &&
              lines.get(entry.line);
            if (!path)
              return {
                verified: false,
                message: t(
                  "Choose an unconditional breakpoint on an action line in the attached automation or script.",
                ),
              };
            paths.add(path);
            return { verified: true, line: source.paths.get(path) };
          });
          if (same) await link.set([...paths]);
          if (live()) reply({ breakpoints });
          return;
        }
        case "threads":
          return reply({
            threads: [...paused.values()].map(({ id, label, path }) => ({
              id,
              name: path.includes("/parallel/") ? label + " · " + path : label,
            })),
          });
        case "scopes":
        case "variables": {
          for (const pause of paused.values()) {
            if (command === "scopes" && typeof args.frameId === "number") {
              const scopes = pause.scopes.get(args.frameId);
              if (scopes) return reply({ scopes });
            }
            if (
              command === "variables" &&
              typeof args.variablesReference === "number"
            ) {
              const values = pause.values.get(args.variablesReference);
              if (values) return reply({ variables: values });
            }
          }
          return reply(undefined, t("This run is no longer paused."));
        }
        case "stackTrace":
        case "stepIn":
        case "continue": {
          const id = args.threadId;
          const pause = typeof id === "number" ? paused.get(id) : undefined;
          if (!pause)
            return reply(undefined, t("This run is no longer paused."));
          if (command === "stackTrace")
            return reply({
              stackFrames: pause.frames,
              totalFrames: pause.frames.length,
            });
          await resume(pause, command === "stepIn" ? "step" : "continue");
          if (live()) reply({ allThreadsContinued: false });
          return;
        }
        default:
          reply(
            undefined,
            t("This operation is unavailable in the Home Assistant debugger."),
          );
      }
    } catch {
      reply(
        undefined,
        t("Home Assistant could not confirm the debugger request."),
      );
      finish();
    }
  }

  return {
    onDidSendMessage: output.event,
    handleMessage,
    hit,
    stop,
    dispose() {
      finish();
      output.dispose();
    },
  };
}
