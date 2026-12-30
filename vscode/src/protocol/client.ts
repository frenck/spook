import { t } from "../i18n.ts";
import { note, type Reason } from "../log.ts";
import {
  activity,
  type ActivitySnapshot,
  type Outcome,
  requestGroup,
  subscriptionGroup,
  subscriptionGroups,
} from "./activity.ts";
import { validResult } from "./answers.ts";
import {
  type CompatibilitySuccess,
  type Contract,
  HomeAssistantUpgrade,
  meetsMin,
} from "./compatibility.ts";
import {
  AuthenticationError,
  InvalidHandshake,
  negotiate,
} from "./handshake.ts";
import {
  createCommands,
  deleteCommands,
  longCommands,
  openCommands,
  saveCommands,
} from "./requests.ts";
import {
  diagnoseSetup,
  isStepThere,
  SetupHandled,
  type SetupHandler,
  SetupRequired,
} from "./setup.ts";
import { CodedError, mapping, readMapping } from "./values.ts";

type Listener = (event: unknown) => void;

export type EditorClient = {
  readonly homeassistant: string;
  readonly result: CompatibilitySuccess;
  lastReceived?(): number;
  activity?(): ActivitySnapshot & {
    pending: number;
    subscriptions: number;
    subscriptionGroups?: { label: string; count: number }[];
  };
  request<T>(type: string, fields?: Record<string, unknown>): Promise<T>;
  subscribe(
    type: string,
    fields: Record<string, unknown>,
    listener: Listener,
  ): Promise<() => void>;
  close(): void;
  // Ends it like the network does, so the home comes back by itself.
  drop(): void;
};

const guidance = {
  not_found: "Home Assistant could not find the requested item.",
  unauthorized: "Sign in with a Home Assistant administrator account.",
  home_assistant_too_old: "Update Home Assistant before using the editor.",
  client_too_old: "Update the Spook extension in VS Code.",
  server_too_old: "Update the Spook integration in Home Assistant.",
  unknown_command: "Check that Spook is installed, loaded and up to date.",
  invalid_response:
    "Unexpected Home Assistant response. Check your Spook installation.",
  disconnected: "Disconnected from Home Assistant. Reconnect and try again.",
  timeout: "Home Assistant did not respond in time. Reconnect and try again.",
  conflict:
    "The saved configuration changed in Home Assistant. Compare with saved before editing further.",
  invalid_config:
    "Home Assistant could not validate this configuration. Check your draft.",
  not_editable:
    "Only automations, scripts, scenes and dashboards managed by Home Assistant can be edited here.",
  storage_error:
    "Home Assistant could not access the configuration file. Check its logs.",
  negotiation_required:
    "The Spook connection changed. Reconnect to Home Assistant.",
  vscode_access_nowhere:
    "This home does not accept VS Code. An administrator can change that in Spook’s panel in Home Assistant, under Settings.",
  vscode_access_home_network:
    "This home only accepts VS Code from its own network, or over Tailscale when that is allowed. Connect with its local address, or ask an administrator to change that in Spook’s panel in Home Assistant, under Settings.",
  create_conflict:
    "That name or URL path is already in use. Choose another one.",
  uncertain_delete:
    "Deletion could not be confirmed. Check Home Assistant before trying again.",
  uncertain_create:
    "Creation could not be confirmed. Check Home Assistant before trying again.",
  uncertain_save:
    "The save could not be confirmed. Compare with saved before trying again.",
  error: "Home Assistant could not complete the request. Check its logs.",
} satisfies Partial<Record<Reason, string>>;

export function editorError(code: string) {
  const key = Object.hasOwn(guidance, code)
    ? (code as keyof typeof guidance)
    : "error";
  return new CodedError(key, t(guidance[key]));
}

function requestError(type: string, fallback: string) {
  if (deleteCommands.has(type)) return editorError("uncertain_delete");
  if (
    type === "spook/editor/rename_dashboard" ||
    type === "spook/editor/dashboard_icon"
  )
    return editorError("uncertain_save");
  if (createCommands.has(type)) return editorError("uncertain_create");
  return editorError(saveCommands.has(type) ? "uncertain_save" : fallback);
}

// Without an answer to one of these, Spook does not know what the home has now.
// A slow answer to anything else is only about that request.
function mustAnswer(type: string) {
  return (
    openCommands.has(type) ||
    createCommands.has(type) ||
    saveCommands.has(type) ||
    deleteCommands.has(type)
  );
}

type Pending = {
  id: number;
  type: string;
  finish(outcome: Outcome, reason?: string): void;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};

// The log has what went wrong, and what took long. A lost connection has its own
// line, not one for everything that was still open.
const slow = 5_000;
function noteRequest(
  type: string,
  outcome: Outcome,
  reason: string | undefined,
  milliseconds: number,
) {
  const request = { request: type, group: requestGroup(type), milliseconds };
  // No Spook is an answer as well, and it comes every few seconds while a person
  // is installing it.
  if (type === "manifest/get" && reason === "not_found") return;
  if (outcome === "success") {
    if (milliseconds >= slow) note("requestSlow", request);
  } else if (outcome !== "disconnected")
    note("requestFailed", { ...request, reason: reason ?? outcome });
}

const idleInterval = 45_000;
const pongTimeout = 15_000;

// What goes along with every connection, whatever it is to.
export type Opening = {
  version: string;
  contract: Contract;
  // Called once, when a connection that worked ends, whoever ended it.
  closed: (reason?: string) => void;
  setup?: SetupHandler;
  signal?: AbortSignal;
};

export async function connectEditor(
  socket: WebSocket,
  token: string,
  { version, contract, closed: onClose, setup, signal }: Opening,
): Promise<EditorClient> {
  const { homeassistant, result } = await negotiate(
    socket,
    token,
    version,
    contract,
    signal,
  ).catch((error: unknown) => {
    socket.close();
    if (error instanceof InvalidHandshake)
      throw editorError("invalid_response");
    if (error instanceof AuthenticationError) throw error;
    throw editorError(
      error instanceof Error && error.name === "TimeoutError"
        ? "timeout"
        : "disconnected",
    );
  });
  if (result.reason !== null && result.reason !== "unknown_command") {
    socket.close();
    if (result.reason === "home_assistant_too_old")
      throw new HomeAssistantUpgrade(
        homeassistant,
        result.minimum ?? contract.homeassistant_min,
      );
    throw editorError(result.reason);
  }
  let closed = false;
  let nextId = 2; // The compatibility request used the first ID.
  const pending = new Map<number, Pending>();
  const listeners = new Map<number, { hear: Listener; group: string }>();
  const stats = activity();
  let heartbeat: ReturnType<typeof setTimeout> | undefined;
  let lastReceived = Date.now();
  let pingId: number | undefined;

  // Keep one timer per session. Busy event streams only update a timestamp.
  function scheduleProbe(delay: number) {
    heartbeat = setTimeout(probe, delay);
    heartbeat.unref?.();
  }

  function probe() {
    if (closed) return;
    const idle = Math.max(0, Date.now() - lastReceived);
    if (idle < idleInterval) return scheduleProbe(idleInterval - idle);

    // Home Assistant replies with a pong instead of a normal request result.
    pingId = nextId++;
    heartbeat = setTimeout(() => close("timeout"), pongTimeout);
    heartbeat.unref?.();
    try {
      socket.send(JSON.stringify({ type: "ping", id: pingId }));
    } catch {
      close();
    }
  }

  function close(reason = "disconnected", cause?: Pending) {
    if (closed) return;
    closed = true;
    clearTimeout(heartbeat);
    socket.onclose = socket.onerror = socket.onmessage = null;
    socket.close();
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      // Only the request that closed the socket timed out or failed.
      entry.finish(
        entry !== cause
          ? "disconnected"
          : reason === "timeout"
            ? "timeout"
            : "failed",
      );
      entry.reject(requestError(entry.type, reason));
    }
    pending.clear();
    listeners.clear();
    if (result.reason === null) onClose(reason);
  }

  socket.onerror = socket.onclose = () => close();
  socket.onmessage = ({ data }) => {
    const message = readMapping(String(data));
    if (!message) {
      close("invalid_response");
      return;
    }
    const { type } = message;
    const id = typeof message.id === "number" ? message.id : undefined;
    if (type === "pong") {
      if (pingId === undefined || id !== pingId) return;
      pingId = undefined;
      clearTimeout(heartbeat);
      scheduleProbe(idleInterval);
      lastReceived = Date.now();
      return;
    }
    lastReceived = Date.now();
    if (type === "event") {
      // Home Assistant may emit before the acknowledgement or after disposal.
      const listener = id === undefined ? undefined : listeners.get(id);
      try {
        listener?.hear(message.event);
      } catch (error) {
        // The socket of `ws` stops reading when this gets there.
        queueMicrotask(() => {
          throw error;
        });
      }
      return;
    }
    const entry = id === undefined ? undefined : pending.get(id);
    if (entry && type === "result") {
      answer(entry, message);
      return;
    }
    // A late reply to a subscription or request that timed out.
    if (
      type === "result" &&
      id !== undefined &&
      Number.isSafeInteger(id) &&
      id >= 2 &&
      id < nextId
    )
      return;

    close("invalid_response", entry);
  };

  function answer(entry: Pending, message: Record<string, unknown>) {
    const { success, result: value, error } = message;
    const code = mapping(error) ? error.code : undefined;
    if (success === true && validResult(entry.type, value)) {
      finish(entry, "success");
      entry.resolve(value);
    } else if (success === false && typeof code === "string") {
      finish(entry, "failed", code);
      refuse(entry, code);
    } else close("invalid_response", entry);
  }

  function finish(entry: Pending, outcome: Outcome, reason?: string) {
    pending.delete(entry.id);
    clearTimeout(entry.timer);
    entry.finish(outcome, reason);
  }

  function refuse(entry: Pending, code: string) {
    const error = editorError(code);
    if (createCommands.has(entry.type) && error.code === "conflict")
      entry.reject(editorError("create_conflict"));
    else if (error.code === "error" || error.code === "not_found")
      entry.reject(requestError(entry.type, error.code));
    else entry.reject(error);

    // Core may deny a single event stream. A protected editor subscription
    // losing permission invalidates the negotiated session just like a write.
    const subscription = listeners.delete(entry.id);
    if (
      (subscription && !entry.type.startsWith("spook/editor/")) ||
      entry.type === "unsubscribe_events"
    )
      return;
    if (error.code === "negotiation_required" || error.code === "unauthorized")
      close(error.code);
  }

  function unsubscribe(subscription: number) {
    if (!listeners.delete(subscription)) return;
    // Nothing listens here anymore, also when Home Assistant refuses this.
    void request("unsubscribe_events", { subscription }).catch(() => {});
  }

  function expire(id: number, type: string) {
    if (mustAnswer(type)) {
      close("timeout", pending.get(id));
      return;
    }
    const entry = pending.get(id);
    entry?.finish("timeout");
    entry?.reject(editorError("timeout"));
    pending.delete(id);
    unsubscribe(id);
  }

  function send<T>(
    id: number,
    type: string,
    fields?: Record<string, unknown>,
  ): Promise<T> {
    if (closed) return Promise.reject(editorError("disconnected"));
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => expire(id, type),
        longCommands.has(type) ? 120_000 : 30_000,
      );
      const started = performance.now();
      const count = stats.start(type);
      pending.set(id, {
        id,
        type,
        finish(outcome, reason) {
          count(outcome);
          noteRequest(type, outcome, reason, performance.now() - started);
        },
        timer,
        resolve: (value) => resolve(value as T),
        reject,
      });
      try {
        socket.send(JSON.stringify({ ...fields, type, id }));
      } catch {
        close();
      }
    });
  }

  function request<T>(type: string, fields?: Record<string, unknown>) {
    return send<T>(nextId++, type, fields);
  }

  async function subscribe(
    type: string,
    fields: Record<string, unknown>,
    listener: Listener,
  ) {
    if (closed) throw editorError("disconnected");
    const id = nextId++;
    listeners.set(id, { hear: listener, group: subscriptionGroup(type) });
    await send(id, type, fields);
    return () => unsubscribe(id);
  }

  if (result.reason !== null) {
    const abort = () => close("closed");
    signal?.addEventListener("abort", abort, { once: true });
    try {
      signal?.throwIfAborted();
      if (!meetsMin(homeassistant, contract.homeassistant_min))
        throw new HomeAssistantUpgrade(
          homeassistant,
          contract.homeassistant_min,
        );
      throw editorError(await diagnoseSetup(request));
    } catch (error) {
      if (setup && error instanceof SetupRequired && isStepThere(error.issue)) {
        const outcome = await setup(error, request, homeassistant);
        if (outcome !== "manual") throw new SetupHandled(outcome === "retry");
      }
      throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
      close();
    }
  }

  scheduleProbe(idleInterval);
  return {
    homeassistant,
    result,
    lastReceived: () => lastReceived,
    activity() {
      // Startup installs a listener early so events preceding the response
      // are delivered. It counts as pending until Home Assistant confirms it.
      let subscriptions = 0;
      const counts = new Map<string, number>();
      for (const [id, { group }] of listeners) {
        if (pending.has(id)) continue;
        subscriptions++;
        counts.set(group, (counts.get(group) ?? 0) + 1);
      }
      return {
        ...stats.snapshot(),
        pending: pending.size,
        subscriptions,
        subscriptionGroups: subscriptionGroups.flatMap((label) => {
          const count = counts.get(label);
          return count ? [{ label, count }] : [];
        }),
      };
    },
    request,
    subscribe,
    close: () => close("closed"),
    drop: () => close(),
  };
}
