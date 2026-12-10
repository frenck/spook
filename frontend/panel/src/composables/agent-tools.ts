/**
 * What AI agents may do in this home through Spook, and the switches.
 *
 * `spook/agent_tools/list` is a list, not a subscription: asked when the
 * page opens, and again when the connection is back. Every change goes
 * through `spook/agent_tools/update`, one after the other, and its answer
 * is the new truth: a switch shows what Spook holds, never what the page
 * hoped for. A change that is refused leaves everything where it was.
 */
import {
  ERR_NOT_SUPPORTED,
  fetchAgentTools,
  type AgentTools,
} from "@spook/shared/websocket/agent-tools-list";
import {
  updateAgentTools,
  type AgentToolsChanges,
} from "@spook/shared/websocket/agent-tools-update";
import { isNotLoaded } from "@spook/shared/websocket/command";
import { onScopeDispose, ref, shallowRef } from "vue";
import { useHass } from "../hass";
import { RETRY_AFTER } from "./rules";

export type AgentToolsProblem = "not_supported" | "not_loaded" | "failed";

const codeOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null
    ? (error as { code?: unknown }).code
    : undefined;

/**
 * Why the list could not be asked. `unknown_command` is what Home Assistant
 * answers while Spook has not registered its commands yet: on its way.
 */
export const agentToolsProblemOf = (error: unknown): AgentToolsProblem => {
  if (codeOf(error) === ERR_NOT_SUPPORTED) {
    return "not_supported";
  }
  if (isNotLoaded(error) || codeOf(error) === "unknown_command") {
    return "not_loaded";
  }
  return "failed";
};

// One change at a time: each answer is the whole truth, so the last one
// asked is the last one taken. Shared by every time the page is open: a
// change still waiting when somebody leaves and comes back is sent by the
// page that is gone, and the list of the new one waits for it.
let line: Promise<unknown> = Promise.resolve();

export const useAgentTools = () => {
  const hass = useHass();
  const answer = shallowRef<AgentTools>();
  const problem = ref<AgentToolsProblem>();
  // What is being switched, like `tool:spook__add_note` or `look_only`.
  // Its switch waits for the answer.
  const busy = shallowRef<ReadonlySet<string>>(new Set());

  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  // Counts every list and every change. An answer older than one the page
  // already took says less, and is let go.
  let asked = 0;
  let taken = 0;

  const take = (ask: number, next: AgentTools) => {
    if (ask < taken) {
      return;
    }
    taken = ask;
    answer.value = next;
    problem.value = undefined;
  };

  const load = async () => {
    clearTimeout(retryTimer);
    retryTimer = undefined;

    // After what is still being changed, or the list is older than that.
    await line;
    if (stopped) {
      return;
    }

    const ask = ++asked;
    try {
      take(ask, await fetchAgentTools(hass.value));
    } catch (error) {
      if (stopped || ask < taken) {
        return;
      }
      problem.value = agentToolsProblemOf(error);
      if (problem.value === "not_loaded") {
        retryTimer = setTimeout(() => void load(), RETRY_AFTER);
      }
    }
  };

  // The connection is back, after Home Assistant restarted or the network
  // dropped: what changed meanwhile, like from another browser, shows.
  const reconnected = () => void load();
  const connection = hass.value.connection;
  connection.addEventListener("ready", reconnected);

  onScopeDispose(() => {
    stopped = true;
    clearTimeout(retryTimer);
    connection.removeEventListener("ready", reconnected);
  });

  void load();

  /**
   * Changes what agents may do, and takes the answer as the new truth.
   * `key` says which switch waits meanwhile. Throws when Home Assistant
   * refuses, and nothing changes.
   */
  const update = (key: string, changes: AgentToolsChanges): Promise<void> => {
    busy.value = new Set([...busy.value, key]);

    const change = async () => {
      const ask = ++asked;
      try {
        take(ask, await updateAgentTools(hass.value, changes));
      } finally {
        const still = new Set(busy.value);
        still.delete(key);
        busy.value = still;
      }
    };

    const done = line.then(change, change);
    line = done.catch(() => undefined);
    return done;
  };

  return { answer, problem, busy, update };
};
