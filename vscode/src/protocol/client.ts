import { t } from "../i18n.ts";
import {
  activity,
  subscriptionGroup,
  subscriptionGroups,
  type ActivitySnapshot,
} from "./activity.ts";
import { mapping } from "./values.ts";
import {
  diagnoseSetup,
  SetupRequired,
  SetupHandled,
  type SetupHandler,
} from "./setup.ts";
import {
  HomeAssistantUpgrade,
  meetsMin,
  type CompatibilitySuccess,
  type Contract,
} from "./compatibility.ts";
import {
  AuthenticationError,
  InvalidHandshake,
  negotiate,
} from "./handshake.ts";

type Listener = (event: unknown) => void;

export interface EditorClient {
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
}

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
  create_conflict:
    "That name or URL path is already in use. Choose another one.",
  uncertain_delete:
    "Deletion could not be confirmed. Check Home Assistant before trying again.",
  uncertain_create:
    "Creation could not be confirmed. Check Home Assistant before trying again.",
  uncertain_save:
    "The save could not be confirmed. Compare with saved before trying again.",
  error: "Home Assistant could not complete the request. Check its logs.",
};

export function editorError(code: string) {
  const key = Object.hasOwn(guidance, code)
    ? (code as keyof typeof guidance)
    : "error";
  return Object.assign(new Error(t(guidance[key])), { code: key });
}

// A slow inspector or completion request must not interrupt a concurrent save.
const optionalReads = new Set([
  "supervisor/ingress/info",
  "supervisor/ingress/session",
  "config/entity_registry/get",
  "config_entries/get",
  "device_automation/condition/list",
  "device_automation/trigger/list",
  "explain_target",
  "get_services_for_target",
  "get_triggers_for_target",
  "get_conditions_for_target",
  "frontend/get_icons",
  "frontend/get_themes",
  "frontend/get_translations",
  "auth/current_user",
  "get_config",
  "get_services",
  "get_states",
  "history/history_during_period",
  "lovelace/dashboards/list",
  "manifest/get",
  "repairs/list_issues",
  "spook/agent_tools/list",
  "spook/editor/ownership",
  "spook/editor/action_schema",
  "spook/editor/audit",
  "spook/editor/automation_categories",
  "spook/editor/find",
  "spook/editor/esphome_nodes",
  "spook/editor/files",
  "spook/editor/shared_yaml",
  "spook/editor/redeem",
  "blueprint/list",
  "spook/editor/category_options",
  "spook/editor/icon_options",
  "spook/editor/label_options",
  "config/category_registry/list",
  "spook/editor/document_categories",
  "spook/editor/entity_runs",
  "spook/editor/icons",
  "spook/editor/linked_runs",
  "spook/editor/mdi_paths",
  "spook/editor/platform_schema",
  "spook/editor/browser",
  "spook/editor/point",
  "spook/editor/preview_card",
  "spook/editor/search",
  "spook/editor/dashboard_routes",
  "spook/editor/dashboard_sources",
  "spook/editor/structure",
  "spook/editor/target_registry",
  "spook/editor/template_functions",
  "spook/editor/validate",
  "spook/template/check",
  "spook/template/format",
  "spook/xray/impact",
  "spook/xray/reach",
  "system_log/list",
  "trace/get",
  "trace/list",
]);

const openCommands = new Set([
  "spook/editor/open_automation",
  "spook/editor/open_script",
  "spook/editor/open_scene",
  "spook/editor/open_dashboard",
  "spook/editor/rename_dashboard",
  "spook/editor/dashboard_icon",
]);
const createCommands = new Set([
  "spook/editor/create_automation",
  "spook/editor/create_script",
  "spook/editor/create_scene",
  "spook/editor/create_dashboard",
]);

const deleteCommands = new Set([
  "spook/editor/delete_automation",
  "spook/editor/delete_script",
  "spook/editor/delete_scene",
  "spook/editor/delete_dashboard",
]);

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

const saveCommands = new Set([
  "spook/editor/save_automation",
  "spook/editor/save_script",
  "spook/editor/save_scene",
  "spook/editor/save_dashboard",
]);

function validReload(value: object) {
  return (
    "loaded" in value &&
    typeof value.loaded === "boolean" &&
    "load_error" in value &&
    (value.load_error === null || typeof value.load_error === "string")
  );
}

function validResult(type: string, value: unknown) {
  if (deleteCommands.has(type))
    return (
      !!value &&
      typeof value === "object" &&
      "deleted" in value &&
      value.deleted === true &&
      validReload(value)
    );
  if (type === "get_states") return Array.isArray(value);
  if (
    !saveCommands.has(type) &&
    !openCommands.has(type) &&
    !createCommands.has(type)
  )
    return value !== undefined;
  if (
    !value ||
    typeof value !== "object" ||
    !("revision" in value) ||
    typeof value.revision !== "string" ||
    !value.revision
  )
    return false;
  const newEntity =
    createCommands.has(type) && type !== "spook/editor/create_dashboard";
  if (newEntity) {
    if (
      !("key" in value) ||
      typeof value.key !== "string" ||
      !value.key ||
      !("entity_id" in value)
    )
      return false;
    const id = value.entity_id;
    if (
      id !== null &&
      (typeof id !== "string" ||
        !/^(automation|script|scene)\.[a-z0-9_]+$/.test(id) ||
        !type.endsWith("_" + id.split(".")[0]))
    )
      return false;
  }
  if (saveCommands.has(type) || newEntity) return validReload(value);
  return (
    "key" in value &&
    typeof value.key === "string" &&
    !!value.key &&
    "ownership" in value &&
    value.ownership === "managed" &&
    "config" in value &&
    mapping(value.config)
  );
}

interface Pending {
  type: string;
  finish: ReturnType<ReturnType<typeof activity>["start"]>;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

const idleInterval = 45_000;
const pongTimeout = 15_000;

export async function connectEditor(
  socket: WebSocket,
  token: string,
  version: string,
  contract: Contract,
  onClose: (reason: string) => void,
  setup?: SetupHandler,
  signal?: AbortSignal,
): Promise<EditorClient> {
  const { homeassistant, result } = await negotiate(
    socket,
    token,
    version,
    contract,
    signal,
  ).catch((error) => {
    socket.close();
    if (error instanceof InvalidHandshake)
      throw editorError("invalid_response");
    if (error instanceof AuthenticationError) throw error;
    throw editorError(
      error?.name === "TimeoutError" ? "timeout" : "disconnected",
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
  const listeners = new Map<number, { listener: Listener; group: string }>();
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
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      close("invalid_response");
      return;
    }
    if (message?.type === "pong") {
      if (pingId === undefined || message.id !== pingId) return;
      pingId = undefined;
      clearTimeout(heartbeat);
      scheduleProbe(idleInterval);
      lastReceived = Date.now();
      return;
    }
    lastReceived = Date.now();
    if (message?.type === "event") {
      // Home Assistant may emit before the acknowledgement or after disposal.
      const listener = listeners.get(message.id)?.listener;
      listener?.(message.event);
      return;
    }
    const entry = pending.get(message?.id);
    if (
      !entry &&
      message?.type === "result" &&
      Number.isSafeInteger(message.id) &&
      message.id >= 2 &&
      message.id < nextId
    ) {
      // A late reply to a timed-out subscription or optional read.
      return;
    }
    if (
      !entry ||
      message.type !== "result" ||
      typeof message.success !== "boolean" ||
      (message.success
        ? !validResult(entry.type, message.result)
        : typeof message.error?.code !== "string")
    ) {
      close("invalid_response", entry);
      return;
    }
    pending.delete(message.id);
    clearTimeout(entry.timer);
    entry.finish(message.success ? "success" : "failed");
    if (message.success) {
      entry.resolve(message.result);
      return;
    }
    const error = editorError(message.error.code);
    if (createCommands.has(entry.type) && error.code === "conflict")
      entry.reject(editorError("create_conflict"));
    else if (error.code === "error" || error.code === "not_found")
      entry.reject(requestError(entry.type, error.code));
    else entry.reject(error);
    // Core may deny a single event stream. A protected editor subscription
    // losing permission invalidates the negotiated session just like a write.
    const subscription = listeners.delete(message.id);
    if (
      (subscription && !entry.type.startsWith("spook/editor/")) ||
      entry.type === "unsubscribe_events"
    )
      return;
    if (error.code === "negotiation_required" || error.code === "unauthorized")
      close(error.code);
  };

  function unsubscribe(subscription: number) {
    if (!listeners.delete(subscription)) return;
    // The local listener is gone even if the server already removed it.
    void request("unsubscribe_events", { subscription }).catch(() => {});
  }

  function expire(id: number, type: string) {
    if (
      type !== "call_service" &&
      type !== "spook/editor/change_category" &&
      type !== "spook/editor/edit_category" &&
      type !== "spook/editor/change_icon" &&
      type !== "spook/editor/change_labels" &&
      type !== "config/category_registry/create" &&
      !optionalReads.has(type) &&
      !listeners.has(id) &&
      type !== "unsubscribe_events"
    ) {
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
        type === "marketplace/repository/install" ? 120_000 : 30_000,
      );
      pending.set(id, {
        type,
        finish: stats.start(type),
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
    listeners.set(id, { listener, group: subscriptionGroup(type) });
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
      if (
        setup &&
        error instanceof SetupRequired &&
        (error.issue === "missing" || error.issue === "unconfigured")
      ) {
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
  };
}
