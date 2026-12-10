/**
 * The AI agents page without the page: how the tools group, what counts as
 * on, and what a search keeps. Plain functions, so the tests need no Home
 * Assistant.
 */
import type {
  AgentTool,
  AgentToolKind,
  AgentTools,
} from "@spook/shared/websocket/agent-tools-list";
import { tidyText } from "@spook/shared/websocket/settings-update";

/**
 * The groups in the order a person reads them: what Spook found first, the
 * deep end last. A group a later Spook adds goes after these.
 */
export const AGENT_GROUPS = [
  "repairs_and_ideas",
  "home_at_a_glance",
  "xray",
  "organizing",
  "automations",
  "dashboards",
  "energy",
  "apps_and_updates",
  "people_and_access",
  "voice_and_ai",
  "troubleshooting",
] as const;

// What only looks first, what can remove last: inside a group, the rows
// read from harmless to the ones to think about.
const KIND_ORDER: AgentToolKind[] = ["looks", "changes", "removes"];

/** A tool, with the title a person reads for it. */
export interface TitledTool extends AgentTool {
  title: string;
  /**
   * Its own switch may be on, but its group is off, or agents may only
   * look and this one changes things. Shown, but held back.
   */
  held: boolean;
}

export interface AgentGroup {
  key: string;
  name: string;
  on: boolean;
  tools: TitledTool[];
  /** How many of its tools an agent gets now. */
  handedOut: number;
}

/**
 * The tools by group, in the order of `AGENT_GROUPS`, each sorted by kind
 * and then by title. A group without a tool in this home is not there.
 */
export const groupTools = (
  answer: AgentTools,
  titleOf: (name: string) => string,
  groupName: (key: string) => string,
  language: string,
): AgentGroup[] => {
  const groupsOff = new Set(answer.groups_off);
  const groups = new Map<string, AgentGroup>();

  for (const tool of answer.tools) {
    let group = groups.get(tool.group);
    if (!group) {
      group = {
        key: tool.group,
        name: groupName(tool.group),
        on: !groupsOff.has(tool.group),
        tools: [],
        handedOut: 0,
      };
      groups.set(tool.group, group);
    }

    const held = !group.on || (answer.look_only && tool.kind !== "looks");
    group.tools.push({ ...tool, title: titleOf(tool.name), held });
    if (tool.handed_out) {
      group.handedOut++;
    }
  }

  for (const group of groups.values()) {
    group.tools.sort(
      (a, b) =>
        KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
        a.title.localeCompare(b.title, language),
    );
  }

  const place = (key: string) => {
    const index = (AGENT_GROUPS as readonly string[]).indexOf(key);
    return index === -1 ? AGENT_GROUPS.length : index;
  };
  return [...groups.values()].sort((a, b) => place(a.key) - place(b.key));
};

/**
 * Whether the search finds this tool. Every word has to be in its title or
 * the name of its group, in any order, and case does not count: "energy
 * device" finds "Take a device off the energy dashboard".
 */
export const matchesSearch = (
  tool: TitledTool,
  group: AgentGroup,
  search: string,
): boolean => {
  const words = search.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const text = `${tool.title}\n${group.name}`.toLocaleLowerCase();
  return words.every((word) => text.includes(word));
};

/** How many tools an agent gets now, of all this home has. */
export const countHandedOut = (answer: AgentTools) => ({
  on: answer.tools.filter((tool) => tool.handed_out).length,
  total: answer.tools.length,
});

/**
 * The characters Spook counts in the instructions: after it took the
 * spaces around them off, and an emoji as one, the way Python counts.
 */
export const instructionsLength = (text: string): number =>
  [...tidyText(text)].length;
