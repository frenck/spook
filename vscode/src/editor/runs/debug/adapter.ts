import {
  EventEmitter,
  window,
  type DebugAdapter,
  type DebugProtocolMessage,
  Uri,
} from "vscode";
import { mapping } from "../../../protocol/values.ts";
import type { attach } from "./session.ts";
import type { debugSource } from "./source.ts";

type Source = NonNullable<Awaited<ReturnType<typeof debugSource>>>;
type Link = Awaited<ReturnType<typeof attach>>;
type Hit = { runId: string; path: string };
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
    resumed.clear();
    event("terminated");
    end();
  }

  function live() {
    if (!ended && current()) return true;
    finish();
    return false;
  }

  async function hit({ runId, path }: Hit) {
    if (!live()) return;
    const line = source.paths.get(path);
    const variables =
      line && (await source.inspect(runId, path).catch(() => undefined));
    if (!live()) return;
    if (
      !line ||
      !variables ||
      [...paused.values()].some((p) => p.runId === runId)
    ) {
      finish();
      void window.showWarningMessage(
        "The paused action could not be verified against the saved document. Debugging ended. Check the run in Home Assistant.",
      );
      return;
    }
    // A repeat may revisit the same action. Fresh handles keep an old
    // Variables request or picker from operating on the next pause.
    const id = ++next;
    const label = resumed.get(runId) ?? "Run " + ++nextRun;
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
          name:
            "Earlier change " +
            (index + 1) +
            " · Line " +
            visit.line +
            " · " +
            visit.path,
          variablesReference,
          expensive: true,
        },
      };
    });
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
        name: currentAction ? path : "Enclosing action · " + action,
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
          name: "Recorded variable changes",
          variablesReference: frameId,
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
    paused.delete(pause.id);
    // A repeat may hit its next breakpoint before resume returns.
    if (mode !== "stop") {
      resumed.set(pause.runId, pause.label);
      if (resumed.size > 128) resumed.delete(resumed.keys().next().value!);
    }
    await link.resume(pause.runId, mode);
    if (!live()) return;
    event("continued", { threadId: pause.id, allThreadsContinued: false });
    event("thread", { reason: "exited", threadId: pause.id });
  }

  async function stop() {
    if (!live()) return;
    const choices = [...paused.values()].map((pause) => ({
      label: pause.label,
      description: "Line " + pause.line,
      pause,
    }));
    if (!choices.length) {
      void window.showInformationMessage(
        "There are no paused Home Assistant runs.",
      );
      return;
    }
    const selected =
      choices.length === 1
        ? choices[0]
        : await window.showQuickPick(choices, {
            title: "Stop a Paused Home Assistant Run",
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
        "Could not confirm the stop. Check the run in Home Assistant.",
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
      return reply(undefined, "Attach to the saved document first.");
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
                message:
                  "Choose an unconditional breakpoint on an action line in the attached document.",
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
            threads: [...paused.values()].map(({ id, label }) => ({
              id,
              name: label,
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
          return reply(undefined, "This run is no longer paused.");
        }
        case "stackTrace":
        case "stepIn":
        case "continue": {
          const id = args.threadId;
          const pause = typeof id === "number" ? paused.get(id) : undefined;
          if (!pause) return reply(undefined, "This run is no longer paused.");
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
            "This operation is unavailable in the Home Assistant debugger.",
          );
      }
    } catch {
      reply(
        undefined,
        "Home Assistant could not confirm the debugger request.",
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
