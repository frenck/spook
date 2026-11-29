/**
 * The rules page without the page: how rules group, and which ones a search
 * and a filter keep. Plain functions, so the tests need no Home Assistant.
 */
import type { SpookRule } from "@spook/shared/websocket/rules-list";
import { needsAttention } from "./rule-health";

/** What the filter on the rules page can show. */
export const RULE_FILTERS = ["all", "on", "off", "open", "attention"] as const;
export type RuleFilter = (typeof RULE_FILTERS)[number];

/** A rule, with the words a person reads for it. */
export interface DescribedRule extends SpookRule {
  name: string;
  description: string;
}

/** The rules that look at one thing, like every rule on automations. */
export interface RuleGroup {
  domain: string;
  name: string;
  rules: DescribedRule[];
}

/** Whether the filter keeps this rule. */
export const passesFilter = (rule: SpookRule, filter: RuleFilter): boolean => {
  switch (filter) {
    case "on":
      return rule.enabled;
    case "off":
      return !rule.enabled;
    case "open":
      return rule.open_issues > 0;
    case "attention":
      return needsAttention(rule);
    default:
      return true;
  }
};

/**
 * Whether the search finds this rule. Every word has to be in its name or
 * its description, in any order, and case does not count: "unknown
 * script" finds "Unknown entities in scripts".
 */
export const matchesSearch = (rule: DescribedRule, search: string): boolean => {
  const words = search.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const text = `${rule.name}\n${rule.description}`.toLocaleLowerCase();
  return words.every((word) => text.includes(word));
};

/**
 * The rules by what they look at. Groups and the rules in them sorted by
 * name, the way a person reads them, not by ID.
 */
export const groupRules = (
  rules: DescribedRule[],
  groupName: (domain: string) => string,
  language: string,
): RuleGroup[] => {
  const byName = (a: { name: string }, b: { name: string }) =>
    a.name.localeCompare(b.name, language);

  const groups = new Map<string, RuleGroup>();
  for (const rule of rules) {
    let group = groups.get(rule.domain);
    if (!group) {
      group = { domain: rule.domain, name: groupName(rule.domain), rules: [] };
      groups.set(rule.domain, group);
    }
    group.rules.push(rule);
  }

  for (const group of groups.values()) {
    group.rules.sort(byName);
  }
  return [...groups.values()].sort(byName);
};

/**
 * What switching a whole group does: on when any of its rules is off, off
 * when all are on. One press then always ends with the group the same.
 */
export const groupSwitch = (group: RuleGroup): Record<string, boolean> => {
  const enable = group.rules.some((rule) => !rule.enabled);
  return Object.fromEntries(group.rules.map((rule) => [rule.rule_id, enable]));
};
