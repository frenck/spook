/**
 * `spook/agent_tools/list`: what AI agents may do in this home through
 * Spook. Administrators only.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** What a tool does to the home: only looks, changes, or can remove. */
export type AgentToolKind = "looks" | "changes" | "removes";

/** One thing an AI agent can do through Spook. */
export interface AgentTool {
  /** Its name, for the panel to find its title by. Never shown. */
  name: string;
  /** The key of the group it is in, like `energy`. */
  group: string;
  /** Its icon, like `mdi:backup-restore` or `spook:xray`. */
  icon: string;
  kind: AgentToolKind;
  /** Its own switch. */
  on: boolean;
  /** Whether an agent gets it now: its group and look only count too. */
  handed_out: boolean;
}

export interface AgentTools {
  /** Only what this home has an integration for. */
  tools: AgentTool[];
  /** The keys of the groups that are switched off. */
  groups_off: string[];
  /** Agents may only look, never change. */
  look_only: boolean;
  /** What the people of this home tell every agent, empty for nothing. */
  instructions: string;
  /** Spook asks agents to say when it helped. */
  ask_credit: boolean;
}

/**
 * The error code of both agent tools commands on a Home Assistant too old
 * for Spook's tools for AI agents. Asking again does not help.
 */
export const ERR_NOT_SUPPORTED = "not_supported";

export const fetchAgentTools = (hass: HomeAssistant): Promise<AgentTools> =>
  callSpookCommand<AgentTools>(hass, "spook/agent_tools/list");
