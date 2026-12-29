/**
 * `spook/agent_tools/update`: switches what AI agents may do in this home
 * through Spook. Administrators only. What is left out stays as it is, and
 * the answer is how it all is now, the same as `spook/agent_tools/list`.
 */
import type { HomeAssistant } from "../hass";
import type { AgentTools } from "./agent-tools-list";
import { callSpookCommand } from "./command";

/** What to switch: `true` is on. Groups by key, tools by name. */
export interface AgentToolsChanges {
  groups?: Record<string, boolean>;
  tools?: Record<string, boolean>;
  look_only?: boolean;
  /** Empty or `null` for none. */
  instructions?: string | null;
  ask_credit?: boolean;
}

/** The most characters the instructions can have, like Spook has it. */
export const AGENT_INSTRUCTIONS_LONGEST = 2000;

export const updateAgentTools = (
  hass: HomeAssistant,
  changes: AgentToolsChanges,
): Promise<AgentTools> =>
  callSpookCommand<AgentTools>(hass, "spook/agent_tools/update", {
    ...changes,
  });
